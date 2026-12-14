import { describe, expect, it } from "vitest";
import { ApiClient, normalizeBaseUrl } from "../src/net/client";
import { ApiError, NetworkError, isAuth, isRetryable, newApiError, redact, safeMessage } from "../src/net/errors";
import { MAX_RETRY_AFTER_MS, backoff, classify, parseRetryAfter } from "../src/net/retry";
import { json, scripted } from "./helpers";

const KEY = "clk_i_k3f9a2x1_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde";
const mk = (transport: ReturnType<typeof scripted>["transport"], extra: Partial<ConstructorParameters<typeof ApiClient>[0]> = {}) => {
  const sleeps: number[] = [];
  const c = new ApiClient({ baseUrl: "https://api.example.com/", apiKey: KEY, transport, sleep: async (ms) => { sleeps.push(ms); }, random: () => 0.5, now: () => 0, ...extra });
  return { c, sleeps };
};

describe("redact and errors", () => {
  it("hides the secret, keeps the id, and is idempotent", () => {
    const once = redact(`failed for ${KEY} today`);
    expect(once).toBe("failed for clk_x_k3f9a2x1_[redacted] today");
    expect(redact(once)).toBe(once);
    expect(redact("clk_i_k3f9a2x1_short")).toBe("clk_i_k3f9a2x1_short");
  });
  it("server messages are cleaned: controls stripped, bounded, key redacted", () => {
    const e = newApiError(400, "", `bad\u0007 ${KEY} ${"x".repeat(500)}`, "r\u0000id");
    expect(e.code).toBe("Bad Request");
    expect(e.message.length).toBeLessThan(300);
    expect(e.message).not.toContain(KEY.slice(20));
    expect(e.requestId).toBe("rid");
  });
  it("classification", () => {
    expect(isAuth(new ApiError(401, "x", "", ""))).toBe(true);
    expect(isAuth(new ApiError(403, "x", "", ""))).toBe(true);
    expect(isAuth(new ApiError(500, "x", "", ""))).toBe(false);
    expect(isRetryable(new ApiError(503, "x", "", ""))).toBe(true);
    expect(isRetryable(new ApiError(400, "x", "", ""))).toBe(false);
    expect(isRetryable(new NetworkError("down"))).toBe(true);
    expect(isRetryable(new NetworkError("tls", true))).toBe(false);
  });
  it("safeMessage never shows a key", () => { expect(safeMessage(new Error(`x ${KEY}`))).not.toContain("AbCdEf"); });
});

describe("retry policy", () => {
  it("backoff doubles from 0.5 s with jitter", () => {
    expect(backoff(0, 0)).toBe(500); expect(backoff(3, 0)).toBe(4000); expect(backoff(1, 0.3)).toBeCloseTo(1300);
  });
  it("Retry-After: seconds, date, capped, junk", () => {
    expect(parseRetryAfter("3", 0)).toBe(3000);
    expect(parseRetryAfter("9999", 0)).toBe(MAX_RETRY_AFTER_MS);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4_000)).toBe(6000);
    expect(parseRetryAfter("soon", 0)).toBeNull(); expect(parseRetryAfter(undefined, 0)).toBeNull();
  });
  it("retries 429/502/503/504 and network errors, not 400/401/404, and stops at 5 attempts", () => {
    const r = () => 0.5;
    for (const s of [429, 502, 503, 504]) expect(classify(s, undefined, 0, undefined, 0, r).retry).toBe(true);
    for (const s of [200, 400, 401, 404, 500]) expect(classify(s, undefined, 0, undefined, 0, r).retry).toBe(false);
    expect(classify(503, undefined, 4, undefined, 0, r).retry).toBe(false);
    expect(classify(0, new NetworkError("x"), 0, undefined, 0, r).retry).toBe(true);
    expect(classify(0, new NetworkError("x", true), 0, undefined, 0, r).retry).toBe(false);
    expect(classify(0, new DOMException("a", "AbortError"), 0, undefined, 0, r).retry).toBe(false);
    expect(classify(429, undefined, 0, "2", 0, r)).toEqual({ retry: true, waitMs: 2000 });
  });
});

describe("normalizeBaseUrl", () => {
  it.each([["https://a.example.com/"], ["http://127.0.0.1:8443"], ["https://a.example.com/api/"]])("accepts %s", (u) => { expect(() => normalizeBaseUrl(u)).not.toThrow(); });
  it.each([["ftp://x"], ["not a url"], ["https://u:p@x.com"], ["https://x.com/?a=1"], ["https://x.com/#f"]])("rejects %s", (u) => { expect(() => normalizeBaseUrl(u)).toThrow(NetworkError); });
});

describe("ApiClient", () => {
  it("sends the bearer key and never prints it", async () => {
    const { transport, calls } = scripted(json({ ok: true }));
    const { c } = mk(transport);
    await c.check();
    expect(calls[0]?.headers["Authorization"]).toBe("Bearer " + KEY);
    expect(calls[0]?.url).toBe("https://api.example.com/v1/health");
    expect(String(c)).not.toContain(KEY); expect(JSON.stringify(c)).not.toContain(KEY);
  });
  it("check fails when the server says it is not ok", async () => {
    await expect(mk(scripted(json({ ok: false })).transport).c.check()).rejects.toThrow(NetworkError);
  });
  it("retries a 503 with Retry-After then succeeds; the body is replayed byte for byte", async () => {
    const { transport, calls } = scripted(json({}, 503, { "retry-after": "2" }), json({ accepted: true, duplicate: false, contacts: 1, fixes: 1, kills: 0 }));
    const { c, sleeps } = mk(transport);
    const body = new TextEncoder().encode('{"batchId":"x"}');
    const r = await c.postRaw(body);
    expect(r.accepted).toBe(true); expect(sleeps).toEqual([2000]);
    expect(calls).toHaveLength(2); expect(calls[0]?.body).toEqual(calls[1]?.body);
    expect(calls[0]?.headers["Content-Type"]).toBe("application/json");
  });
  it("gives up after 5 attempts and surfaces the API error", async () => {
    const { transport, calls } = scripted(json({ error: { code: "busy", message: "later", requestId: "r1" } }, 503));
    const { c } = mk(transport);
    await expect(c.charts()).rejects.toMatchObject({ status: 503, code: "busy", requestId: "r1" });
    expect(calls).toHaveLength(5);
  });
  it("401 is not retried", async () => {
    const { transport, calls } = scripted(json({ error: { code: "unauthorized", message: "no" } }, 401));
    await expect(mk(transport).c.charts()).rejects.toSatisfy(isAuth);
    expect(calls).toHaveLength(1);
  });
  it("gzips bodies over 1 KiB when a gzip function is provided", async () => {
    const { transport, calls } = scripted(json({ accepted: true }));
    const { c } = mk(transport, { gzip: async (b) => b.slice(0, 10) });
    await c.postRaw(new Uint8Array(2000));
    expect(calls[0]?.headers["Content-Encoding"]).toBe("gzip");
    const { transport: t2, calls: c2 } = scripted(json({ accepted: true }));
    await mk(t2, { gzip: async (b) => b }).c.postRaw(new Uint8Array(100));
    expect(c2[0]?.headers["Content-Encoding"]).toBeUndefined();
  });
  it("sweep: sorted query, ETag revalidation, 304 served from cache", async () => {
    const { transport, calls } = scripted(
      json({ serverTime: 1, ruleset: "pvp", contacts: [{ guid: "g" }] }, 200, { etag: '"v1"' }),
      { status: 304, headers: {}, body: "" });
    const { c } = mk(transport);
    const a = await c.sweep({ ruleset: "pvp", zone: 1426, maxAgeSec: 900 });
    expect(calls[0]?.url).toBe("https://api.example.com/v1/sweep?maxAgeSec=900&ruleset=pvp&zone=1426");
    expect(a.notModified).toBe(false);
    const b = await c.sweep({ ruleset: "pvp", zone: 1426, maxAgeSec: 900 });
    expect(calls[1]?.headers["If-None-Match"]).toBe('"v1"');
    expect(b.notModified).toBe(true); expect(b.contacts).toHaveLength(1);
  });
  it("304 with an empty cache is an error", async () => {
    await expect(mk(scripted({ status: 304, headers: {}, body: "" }).transport).c.sweep({})).rejects.toThrow(/nothing is cached/);
  });
  it("rejects non-JSON answers and oversized bodies without retrying", async () => {
    await expect(mk(scripted({ status: 200, headers: { "content-type": "text/html" }, body: "<html>" }).transport).c.charts()).rejects.toThrow(/Crimson Ledger address/);
    await expect(mk(scripted({ status: 200, headers: { "content-type": "application/json" }, body: "x".repeat((4 << 20) + 1) }).transport).c.charts()).rejects.toThrow(/too large/);
    await expect(mk(scripted({ status: 200, headers: { "content-type": "application/json" }, body: "{oops" }).transport).c.charts()).rejects.toThrow(/expected format/);
  });
  it("network failure is retried then reported without the URL", async () => {
    const { transport, calls } = scripted(new NetworkError("cannot reach the server"));
    await expect(mk(transport).c.charts()).rejects.toThrow("cannot reach the server");
    expect(calls).toHaveLength(5);
  });
  it("read endpoints build the right paths", async () => {
    const { transport, calls } = scripted(json({ players: [], ranking: [], charts: [], guid: "g", fixes: [], maps: [], total: 0, name: "n" }));
    const { c } = mk(transport);
    await c.players("pvp", "ann", 10); await c.trail("pvp", "Player-1-AAAA", { mapId: 1, limit: 5, since: 9 }); await c.bounty("rp", 3);
    expect(calls.map((x) => x.url.replace("https://api.example.com", ""))).toEqual([
      "/v1/players?limit=10&q=ann&ruleset=pvp", "/v1/players/Player-1-AAAA/trail?limit=5&map=1&ruleset=pvp&since=9", "/v1/bounty?limit=3&ruleset=rp"]);
  });
  it("an aborted sleep cancels the retry loop", async () => {
    const { transport } = scripted(json({}, 503));
    const c = new ApiClient({ baseUrl: "https://a.example.com", apiKey: "k", transport, sleep: async () => { throw new DOMException("x", "AbortError"); } });
    await expect(c.charts()).rejects.toThrow();
  });
});
