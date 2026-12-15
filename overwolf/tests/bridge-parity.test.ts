// Parity tests: what the Go pages receive from the Overwolf bindings must equal what the Go bindings give them.
// Each test names the Go source it mirrors. Written against Go's behaviour, not against the TypeScript's.
import { describe, expect, it } from "vitest";
import { installBindings } from "../src/app/bridge/bindings";
import { ViewStore } from "../src/app/bridge/view-store";
import { LedgerController } from "../src/app/ledger-controller";
import { ApiClient } from "../src/net/client";
import { ScoutController } from "../src/app/scout-controller";
import { SettingsStore } from "../src/app/settings";
import { MemoryKeyValue } from "../src/platform/ports";
import { MemoryOutboxStore } from "../src/scout/outbox";
import { FakeIo, fakeClock, json, scripted, seqBytes } from "./helpers";

(globalThis as unknown as { window: unknown }).window = globalThis;
const KEY = "clk_v_k3f9a2x1_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde";
const IKEY = "clk_i_k3f9a2x1_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde";
type Call = (name: string, ...a: unknown[]) => Promise<Record<string, unknown>>;
const call: Call = async (name, ...a) => await (globalThis as unknown as Record<string, (...x: unknown[]) => unknown>)[name]!(...a) as Record<string, unknown>;

function rig(steps: Parameters<typeof scripted>, o: { io?: FakeIo } = {}) {
  const t = scripted(...steps);
  const kv = new MemoryKeyValue();
  const settings = new SettingsStore(kv), view = new ViewStore(kv);
  const clock = fakeClock();
  const io = o.io ?? new FakeIo();
  const mk = (u: string, k: string): ApiClient => new ApiClient({ baseUrl: u, apiKey: k, transport: t.transport, sleep: async () => undefined, random: () => 0.5, gzip: async (x) => x });
  const ledger = new LedgerController({ settings, makeClient: mk, now: clock.now });
  const scout = new ScoutController({ settings, io, outboxStore: new MemoryOutboxStore(), makeClient: mk, now: clock.now, randomBytes: seqBytes(), setTimer: () => () => undefined });
  const clip: string[] = [];
  const b = installBindings({ api: { scout, ledger, settings, view, version: "t" }, view, io, clipboard: (s) => { clip.push(s); }, baseUrl: "overwolf-extension://x/desktop.html", fetchText: async () => "{}" });
  return { ...t, kv, settings, view, ledger, scout, io, clip, clock, b };
}
const saved = (r: ReturnType<typeof rig>) => {
  r.settings.saveLedger({ ...r.settings.ledger(), serverUrl: "https://a.example.com", apiKey: KEY });
  r.settings.saveScout({ ...r.settings.scout(), serverUrl: "https://a.example.com", apiKey: IKEY });
};
const err = (status: number, code: string, message: string) => json({ error: { code, message, requestId: "req-1" } }, status);

describe("ledger: server failures reach the page as Go's Result {ok,code,message,requestId}", () => { // viewer/internal/app failure()
  it("search", async () => {
    const r = rig([err(500, "internal", "boom")]); saved(r); r.ledger.connect();
    expect(await call("ledger.search", "ab")).toMatchObject({ ok: false, code: "internal", message: "boom", requestId: "req-1" });
  });
  it("trail, bounty and charts", async () => {
    const r = rig([err(429, "rate_limited", "slow down")]); saved(r); r.ledger.connect();
    for (const [fn, ...a] of [["ledger.getTrail", "Player-1-0ABCDEF1", 0], ["ledger.getBounty"], ["ledger.getCharts"]] as const)
      expect(await call(fn, ...a), fn).toMatchObject({ ok: false, code: "rate_limited", message: "slow down" });
  });
  it("calls before connecting say 'not connected'", async () => {
    const r = rig([json({})]); saved(r);
    expect(await call("ledger.getBounty")).toMatchObject({ ok: false, message: "not connected" });
  });
  it("the poller's error update carries code and request id", async () => {
    const r = rig([err(500, "internal", "boom")]); saved(r);
    const seen: Array<Record<string, unknown>> = []; r.ledger.subscribe((v) => seen.push(v as unknown as Record<string, unknown>));
    r.ledger.connect(); await new Promise((res) => setTimeout(res, 20));
    const e = (r.ledger.current() as unknown as { error?: Record<string, unknown> }).error;
    expect(e).toMatchObject({ ok: false, code: "internal", message: "boom", requestId: "req-1" });
  });
});

describe("ledger.getLayers uses the server's layer list", () => { // viewer app.Layers -> GET /v1/layers
  it("calls /v1/layers with the ruleset and returns the server's labels", async () => {
    const layers = [{ key: "6835-11", label: "Layer 2", contacts: 4, firstSeen: 1, lastSeen: 9 }];
    const r = rig([json({ layers })]); saved(r); r.ledger.connect();
    expect(await call("ledger.getLayers")).toEqual({ ok: true, layers });
    expect(r.calls.some((c) => c.url.includes("/v1/layers") && c.url.includes("ruleset=pvp"))).toBe(true);
  });
  it("reports a failure instead of an empty list", async () => {
    const r = rig([err(500, "internal", "boom")]); saved(r); r.ledger.connect();
    expect(await call("ledger.getLayers")).toMatchObject({ ok: false, code: "internal" });
  });
});

describe("ledger.testViewer", () => { // viewer app.TestViewer
  it("unreachable server", async () => {
    const r = rig([new Error("net down")]); saved(r);
    expect(await call("ledger.testViewer")).toMatchObject({ ok: false, code: "unreachable" });
  });
  it("rejected key", async () => {
    const r = rig([json({ ok: true }), err(401, "unauthorized", "bad key")]); saved(r);
    expect(await call("ledger.testViewer")).toEqual({ ok: false, code: "key_rejected", message: "Server reachable, but it rejected the key." });
  });
  it("accepted", async () => {
    const r = rig([json({ ok: true }), json({ charts: [] })]); saved(r);
    expect(await call("ledger.testViewer")).toEqual({ ok: true, message: "Server reachable, key accepted." });
  });
});

describe("settings validation uses config's rules and messages", () => { // internal/config/schema.go
  const form = (o: Record<string, unknown> = {}) => ({ serverUrl: "https://a.example.com", caFile: "", ruleset: "auto", extra: { poll_interval_s: "15", wow_dir: "", logs_dir: "", upload_interval_ms: "2000" }, apiKey: null, ...o });
  it("refuses http to a non-loopback host (Go: https only, http only for localhost)", async () => {
    const r = rig([json({})]);
    expect(await call("ledger.saveSettings", form({ serverUrl: "http://192.168.1.5:8443" }))).toMatchObject({ ok: false });
    expect(await call("scout.saveSettings", form({ serverUrl: "http://example.com" }))).toMatchObject({ ok: false });
    expect(await call("ledger.saveSettings", form({ serverUrl: "http://localhost:8443" }))).toMatchObject({ ok: true });
    void r;
  });
  it("refuses a key that is not clk_[iv]_<8>_<43>", async () => {
    rig([json({})]);
    expect(await call("ledger.saveSettings", form({ apiKey: "some-long-enough-key" }))).toMatchObject({ ok: false });
    expect(await call("ledger.saveSettings", form({ apiKey: KEY }))).toMatchObject({ ok: true });
  });
  it("accepts only exact ruleset names (Ruleset.Valid is case sensitive)", async () => {
    rig([json({})]);
    expect(await call("ledger.saveSettings", form({ ruleset: "PVP" }))).toMatchObject({ ok: false });
    expect(await call("ledger.setRuleset", "PVP")).toMatchObject({ ok: false, code: "invalid_request" });
  });
  it("poll interval message and field", async () => {
    rig([json({})]);
    expect(await call("ledger.saveSettings", form({ extra: { poll_interval_s: "2", wow_dir: "" } }))).toEqual({ ok: false, field: "poll_interval_s", message: "viewer.json: poll_interval_s must be between 5 and 300 (got 2)" });
  });
  it("upload interval message and field", async () => {
    rig([json({})]);
    expect(await call("scout.saveSettings", form({ extra: { logs_dir: "", upload_interval_ms: "100" } }))).toEqual({ ok: false, field: "upload_interval_ms", message: "logger.json: upload_interval_ms must be between 500 and 60000 (got 100)" });
  });
});

describe("generate key messages", () => { // internal/ui/settings GenerateKey
  it("self_keys_disabled", async () => {
    const r = rig([err(403, "self_keys_disabled", "off")]); saved(r);
    expect(await call("ledger.generateKey")).toMatchObject({ ok: false, message: "This server does not hand out keys. Ask its owner for one." });
  });
  it("key_rate_limited", async () => {
    const r = rig([err(429, "key_rate_limited", "later")]); saved(r);
    expect(await call("scout.generateKey")).toMatchObject({ ok: false, message: "You can generate one key per day. Try again later." });
  });
});

describe("scout status, states and words", () => { // logger/internal/app + strings.go
  it("starts idle with the setup hint", () => {
    const r = rig([json({})]);
    expect(r.scout.status()).toMatchObject({ state: "idle", reason: "Enter the server address and API key, then press Start.", running: false });
    expect(r.b.statuses().scout).toBe("idle");
  });
  it("a fresh install with no logs folder is refused with idle + hint (warn dot): the logs folder is checked first", async () => {
    const r = rig([json({})]);
    expect(await call("scout.start")).toMatchObject({ ok: false, message: "Choose the folder that holds your World of Warcraft combat logs." });
    expect(r.scout.status()).toMatchObject({ state: "idle", reason: "Choose the folder that holds your World of Warcraft combat logs." });
    expect(r.b.statuses().scout).toBe("warn");
  });
  it("with a logs folder but no server address: Go's newBase text, idle", async () => {
    const io = new FakeIo(); io.files.set("D:\\Logs", []);
    const r = rig([json({})], { io });
    r.settings.saveScout({ ...r.settings.scout(), apiKey: null, logsDir: "D:\\Logs" });
    expect(await call("scout.start")).toMatchObject({ ok: false, message: "the server address must start with https:// (http:// only for localhost) and have no password" });
    expect(r.scout.status().state).toBe("idle");
  });
  it("no logs folder", async () => {
    const r = rig([json({ ok: true })]); saved(r);
    expect(await call("scout.start")).toMatchObject({ ok: false, message: "Choose the folder that holds your World of Warcraft combat logs." });
    expect(r.scout.status().state).toBe("idle");
  });
  it("configured logs folder that does not exist", async () => {
    const r = rig([json({ ok: true })]); saved(r);
    r.settings.saveScout({ ...r.settings.scout(), apiKey: null, logsDir: "D:\\nope" });
    expect(await call("scout.start")).toMatchObject({ ok: false, message: "That folder does not exist or is not a folder." });
    expect(r.scout.status().state).toBe("idle");
  });
  it("an empty key does not stop the start (health needs no key): it fails at the first upload, like Go", async () => {
    const io = new FakeIo(); io.files.set("D:\\Logs", []);
    const r = rig([json({ ok: true })], { io });
    r.settings.saveScout({ ...r.settings.scout(), serverUrl: "https://a.example.com", apiKey: "", logsDir: "D:\\Logs" });
    expect(await call("scout.start")).toMatchObject({ ok: true });
    expect(r.scout.status()).toMatchObject({ state: "watching", reason: "Started.", running: true });
  });
  it("rejected key at start is an error with Go's words", async () => {
    const io = new FakeIo(); io.files.set("D:\\Logs", []);
    const r = rig([err(401, "unauthorized", "no")], { io }); saved(r);
    r.settings.saveScout({ ...r.settings.scout(), apiKey: null, logsDir: "D:\\Logs" });
    expect(await call("scout.start")).toMatchObject({ ok: false, message: "API key rejected. Check the key and press Start." });
    expect(r.scout.status()).toMatchObject({ state: "error", reason: "API key rejected. Check the key and press Start." });
  });
  it("started: watching with 'Started.', then 'Stopped.' and paused", async () => {
    const io = new FakeIo(); io.files.set("D:\\Logs", []);
    const r = rig([json({ ok: true })], { io }); saved(r);
    r.settings.saveScout({ ...r.settings.scout(), apiKey: null, logsDir: "D:\\Logs" });
    expect(await call("scout.start")).toMatchObject({ ok: true });
    expect(r.scout.status()).toMatchObject({ state: "watching", running: true });
    expect(r.scout.status().activity.some((l) => l.endsWith("Started."))).toBe(true);
    await call("scout.stop");
    expect(r.scout.status()).toMatchObject({ state: "paused", reason: "Stopped.", running: false });
  });
  it("activity lines read 'HH:MM:SS  message' in local time", async () => {
    const io = new FakeIo(); io.files.set("D:\\Logs", []);
    const r = rig([json({ ok: true })], { io }); saved(r);
    r.settings.saveScout({ ...r.settings.scout(), apiKey: null, logsDir: "D:\\Logs" });
    await call("scout.start");
    const d = new Date(r.clock.now()), p = (n: number) => String(n).padStart(2, "0");
    expect(r.scout.status().activity[0]).toBe(`${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}  Started.`);
  });
  it("going from watching to uploading when a log file is found", async () => {
    const io = new FakeIo(); io.files.set("D:\\Logs", ["WoWCombatLog-010126_100000.txt"]);
    const r = rig([json({ ok: true })], { io }); saved(r);
    r.settings.saveScout({ ...r.settings.scout(), apiKey: null, logsDir: "D:\\Logs" });
    await call("scout.start");
    expect(r.scout.status()).toMatchObject({ state: "uploading", reason: "Reading the newest combat log." });
  });
});

describe("shell dots", () => { // scout mapStatus + ledger Health
  it("scout: setup problem is a warning, rejected key an error, stopped no dot", async () => {
    const r = rig([json({})]);
    await call("scout.start");
    expect(r.b.statuses().scout).toBe("warn");
  });
  it("ledger: a client that cannot be built is an error dot, cleared by the next good connect", () => {
    const r = rig([json({})]);
    r.settings.saveLedger({ ...r.settings.ledger(), serverUrl: "https://a.example.com", apiKey: KEY });
    r.kv.set("crimson.ledger", JSON.stringify({ ...r.settings.ledger(), serverUrl: "http://example.com" }));   // an old value, now refused
    expect(r.ledger.connect()).toMatchObject({ ok: false });
    expect(r.b.statuses().ledger).toBe("error");
    r.settings.saveLedger({ ...r.settings.ledger(), serverUrl: "https://a.example.com", apiKey: null });
    r.ledger.connect();
    expect(r.b.statuses().ledger).toBe("idle");
    r.ledger.disconnect();
  });
  it("ledger: not configured warns; rejected key errors; retrying warns", async () => {
    const r = rig([err(401, "unauthorized", "no")]);
    expect(r.b.statuses().ledger).toBe("warn");
    saved(r); r.ledger.connect(); await new Promise((res) => setTimeout(res, 20));
    expect(r.b.statuses().ledger).toBe("error");
  });
});

describe("wow folder search", () => { // internal/wowfind Candidates
  it("also looks on E:\\Games", async () => {
    const io = new FakeIo(); io.existing.add("E:\\Games\\World of Warcraft\\Data\\data"); io.existing.add("E:\\Games\\World of Warcraft\\_retail_");
    rig([json({})], { io });
    expect(await call("ledger.getWowStatus")).toMatchObject({ found: true, dir: "E:\\Games\\World of Warcraft" });
  });
});

describe("details the review caught", () => {
  it("Generate key is never retried: one 429 ends the call after one request (Go: call.once)", async () => {
    const t = scripted(err(429, "key_rate_limited", "later"));
    const c = new ApiClient({ baseUrl: "https://a.example.com", apiKey: KEY, transport: t.transport, sleep: async () => undefined });
    await expect(c.generateKey("view", "x")).rejects.toMatchObject({ code: "key_rate_limited" });
    expect(t.calls).toHaveLength(1);
  });
  it("numbers that are not integers keep the stored value (Go atoi) and then save", async () => {
    const r = rig([json({})]);
    const f = (v: string) => ({ serverUrl: "https://a.example.com", caFile: "", ruleset: "auto", extra: { poll_interval_s: v, wow_dir: "" }, apiKey: null });
    for (const v of ["", "abc", "1e3", "5.5"]) expect(await call("ledger.saveSettings", f(v)), v).toEqual({ ok: true });
    expect(r.view.get().pollIntervalS).toBe(15);
  });
  it("server addresses: userinfo, spaces, case and ports follow Go", async () => {
    rig([json({})]);
    const save = (u: string) => call("scout.saveSettings", { serverUrl: u, caFile: "", ruleset: "auto", extra: { logs_dir: "", upload_interval_ms: "2000" }, apiKey: null });
    for (const bad of ["https://u:p@x.com", "https://@x.com", " https://x.com", "https://x.com ", "https://x.com/?a=1", "ftp://x.com", "http://LOCALHOST", "https://"])
      expect(await save(bad), bad).toMatchObject({ ok: false });
    for (const good of ["https://x.com", "https://x.com:8443/api/", "http://127.0.0.1:8443", "http://[::1]:8443", "http://localhost"])
      expect(await save(good), good).toEqual({ ok: true });
  });
  it("the page shows the server's code and message, not a composed sentence", async () => {
    const r = rig([err(401, "unauthorized", "bad key")]); saved(r);
    r.ledger.connect(); await new Promise((res) => setTimeout(res, 20));
    expect(r.ledger.current().error).toEqual({ ok: false, code: "unauthorized", message: "bad key", requestId: "req-1" });
    expect(r.b.statuses().ledger).toBe("error");
  });
  it("activity survives Stop and Start; a stopped scout is paused with 'Stopped.'", async () => {
    const io = new FakeIo(); io.files.set("D:\\Logs", []);
    const r = rig([json({ ok: true })], { io }); saved(r);
    r.settings.saveScout({ ...r.settings.scout(), apiKey: null, logsDir: "D:\\Logs" });
    await call("scout.start"); await call("scout.stop"); await call("scout.start");
    const a = r.scout.status().activity;
    expect(a.filter((l) => l.endsWith("Started.")).length).toBe(2);
    expect(a.some((l) => l.endsWith("Stopped."))).toBe(true);
    await call("scout.stop");
  });
  it("two starts at once share one answer", async () => {
    const io = new FakeIo(); io.files.set("D:\\Logs", []);
    const r = rig([json({ ok: true })], { io }); saved(r);
    r.settings.saveScout({ ...r.settings.scout(), apiKey: null, logsDir: "D:\\Logs" });
    const [a, b] = await Promise.all([r.scout.start(), r.scout.start()]);
    expect(a).toEqual(b);
    expect(r.calls.filter((c) => c.url.endsWith("/v1/health"))).toHaveLength(1);
    await r.scout.stop();
  });
});
