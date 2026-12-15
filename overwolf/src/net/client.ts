// Crimson Ledger API client. Mirrors internal/apiclient. The transport is injected: fetch in production, a fake in tests.
import type { Chart, KillTotal, Ping, Ruleset, SweepContact, Fix } from "../core/types";
import { ApiError, ERR_NOT_JSON, ERR_TOO_LARGE, NetworkError, newApiError } from "./errors";
import { classify } from "./retry";
import { NEW_BASE_MSG, serverUrlProblem } from "./server-url";

export interface HttpRequest {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: Uint8Array;
  timeoutMs: number;
  signal?: AbortSignal;
}
export interface HttpResponse { status: number; headers: Record<string, string>; body: string }
/** Rejects with NetworkError for connection-level failures. Header names in the response are lower-case. */
export type Transport = (req: HttpRequest) => Promise<HttpResponse>;

export interface ClientOptions {
  baseUrl: string;
  apiKey: string;
  transport: Transport;
  userAgent?: string;
  timeoutMs?: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  gzip?: (b: Uint8Array) => Promise<Uint8Array>;
}

export const MAX_RESPONSE_BYTES = 4 << 20;
export const GZIP_MIN_BYTES = 1024;
const ETAG_CACHE_SIZE = 32;

export interface PingResult { accepted: boolean; duplicate: boolean; contacts: number; fixes: number; kills: number }
export interface SweepResult { serverTime: number; ruleset: Ruleset; contacts: SweepContact[]; notModified: boolean }
export interface GeneratedKey { keyId: string; key: string; scope: string; createdAt: number; nextAllowedAt: number }
export interface PlayerSummary { guid: string; name: string; reaction: string; fixes: number; firstSeen: number; lastSeen: number }
export interface LayerInfo { key: string; label: string; contacts: number; firstSeen: number; lastSeen: number }
export interface Trail { guid: string; name: string; total: number; maps: Array<{ mapId: number; zone: string; count: number }>; fixes: Fix[] }

/** Validate and normalise a server address like apiclient.newBase: one message for every refusal. The text is not trimmed. */
export function normalizeBaseUrl(raw: string): URL {
  if (serverUrlProblem(raw) !== null) throw new NetworkError(NEW_BASE_MSG, true);
  const u = new URL(raw);
  u.pathname = u.pathname.replace(/\/+$/, "");
  return u;
}

export class ApiClient {
  private base: URL;
  private cache = new Map<string, { etag: string; body: string }>();
  private opt: Required<Omit<ClientOptions, "baseUrl" | "apiKey" | "transport" | "gzip">> & Pick<ClientOptions, "gzip">;

  constructor(private o: ClientOptions) {
    this.base = normalizeBaseUrl(o.baseUrl);
    this.opt = {
      userAgent: o.userAgent ?? "crimson-overwolf/1.0", timeoutMs: o.timeoutMs ?? 15_000,
      now: o.now ?? Date.now, random: o.random ?? Math.random, gzip: o.gzip,
      sleep: o.sleep ?? ((ms, signal) => new Promise<void>((res, rej) => {
        const t = setTimeout(res, ms);
        signal?.addEventListener("abort", () => { clearTimeout(t); rej(new DOMException("aborted", "AbortError")); }, { once: true });
      })),
    };
  }

  toString(): string { return `ApiClient{${this.base.origin}}`; }          // never the key
  toJSON(): string { return this.toString(); }

  async check(signal?: AbortSignal): Promise<void> {
    const { value } = await this.do<{ ok: boolean }>({ method: "GET", path: "/v1/health" }, signal);
    if (!value.ok) throw new NetworkError("the server did not report itself healthy", true);
  }

  async postPing(p: Ping, signal?: AbortSignal): Promise<PingResult> {
    return this.postRaw(new TextEncoder().encode(JSON.stringify(p)), signal);
  }

  /** Resend stored bytes unchanged: same batchId, so the server treats the retry as idempotent. */
  async postRaw(body: Uint8Array, signal?: AbortSignal): Promise<PingResult> {
    let payload = body, gz = false;
    if (body.length > GZIP_MIN_BYTES && this.opt.gzip) { payload = await this.opt.gzip(body); gz = true; }
    const { value } = await this.do<PingResult>({ method: "POST", path: "/v1/pings", body: payload, gzip: gz }, signal);
    return value;
  }

  async sweep(p: { ruleset?: Ruleset; zone?: number; guid?: string; maxAgeSec?: number }, signal?: AbortSignal): Promise<SweepResult> {
    const q = new URLSearchParams();
    if (p.ruleset) q.set("ruleset", p.ruleset);
    if (p.zone !== undefined) q.set("zone", String(p.zone));
    if (p.guid) q.set("guid", p.guid);
    if (p.maxAgeSec && p.maxAgeSec > 0) q.set("maxAgeSec", String(p.maxAgeSec));
    const { value, notModified } = await this.do<Omit<SweepResult, "notModified">>({ method: "GET", path: "/v1/sweep", query: q, cached: true }, signal);
    return { ...value, contacts: value.contacts ?? [], notModified };
  }

  async players(ruleset: Ruleset | "", text: string, limit = 0, signal?: AbortSignal): Promise<PlayerSummary[]> {
    const q = new URLSearchParams({ q: text });
    if (ruleset) q.set("ruleset", ruleset);
    if (limit > 0) q.set("limit", String(limit));
    const { value } = await this.do<{ players: PlayerSummary[] }>({ method: "GET", path: "/v1/players", query: q, cached: true }, signal);
    return value.players ?? [];
  }

  async trail(ruleset: Ruleset | "", guid: string, f: { mapId?: number; limit?: number; since?: number } = {}, signal?: AbortSignal): Promise<Trail> {
    const q = new URLSearchParams();
    if (ruleset) q.set("ruleset", ruleset);
    if (f.mapId !== undefined) q.set("map", String(f.mapId));
    if (f.limit && f.limit > 0) q.set("limit", String(f.limit));
    if (f.since && f.since > 0) q.set("since", String(f.since));
    const { value } = await this.do<Trail>({ method: "GET", path: `/v1/players/${encodeURIComponent(guid)}/trail`, query: q, cached: true }, signal);
    return value;
  }

  async bounty(ruleset: Ruleset | "", limit = 0, signal?: AbortSignal): Promise<KillTotal[]> {
    const q = new URLSearchParams();
    if (ruleset) q.set("ruleset", ruleset);
    if (limit > 0) q.set("limit", String(limit));
    const { value } = await this.do<{ ranking: KillTotal[] }>({ method: "GET", path: "/v1/bounty", query: q, cached: true }, signal);
    return value.ranking ?? [];
  }

  /** Self-service key (docs/PLAN-keys.md). The server revokes the caller's current key; 429 carries nextAllowedAt. */
  async generateKey(scope: "ingest" | "view", label: string, replaces = "", signal?: AbortSignal): Promise<GeneratedKey> {
    const body = new TextEncoder().encode(JSON.stringify({ scope, label, ...(replaces ? { replaces } : {}) }));
    const { value } = await this.do<GeneratedKey>({ method: "POST", path: "/v1/keys/self", body, once: true }, signal);
    return value;
  }

  async layers(ruleset: Ruleset | "", signal?: AbortSignal): Promise<LayerInfo[]> {
    const q = new URLSearchParams();
    if (ruleset) q.set("ruleset", ruleset);
    const { value } = await this.do<{ layers: LayerInfo[] }>({ method: "GET", path: "/v1/layers", query: q, cached: true }, signal);
    return value.layers ?? [];
  }

  async charts(signal?: AbortSignal): Promise<Chart[]> {
    const { value } = await this.do<{ charts: Chart[] }>({ method: "GET", path: "/v1/charts", cached: true }, signal);
    return value.charts ?? [];
  }

  private async do<T>(c: { method: "GET" | "POST"; path: string; query?: URLSearchParams; body?: Uint8Array; gzip?: boolean; cached?: boolean; once?: boolean }, signal?: AbortSignal): Promise<{ value: T; notModified: boolean }> {
    if (c.query) c.query.sort();                                   // canonical cache key
    const qs = c.query && [...c.query].length > 0 ? "?" + c.query.toString() : "";
    const url = this.base.origin + this.base.pathname.replace(/\/+$/, "") + c.path + qs;
    const cacheKey = c.path + qs;
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (this.o.apiKey) headers["Authorization"] = "Bearer " + this.o.apiKey;
      if (c.body) { headers["Content-Type"] = "application/json"; if (c.gzip) headers["Content-Encoding"] = "gzip"; }
      const hit = c.cached ? this.cache.get(cacheKey) : undefined;
      if (hit) headers["If-None-Match"] = hit.etag;
      let res: HttpResponse | undefined, err: unknown;
      try { res = await this.o.transport({ method: c.method, url, headers, body: c.body, timeoutMs: this.opt.timeoutMs, signal }); } catch (e) { err = e; }
      const d = c.once ? { retry: false as const } : classify(res?.status ?? 0, err, attempt, res?.headers["retry-after"], this.opt.now(), this.opt.random);
      if (!d.retry) return this.finish<T>(c.cached === true, cacheKey, res, err);
      await this.opt.sleep(d.waitMs, signal);
    }
  }

  private finish<T>(cached: boolean, key: string, res: HttpResponse | undefined, err: unknown): { value: T; notModified: boolean } {
    if (!res) throw err instanceof NetworkError ? err : new NetworkError("cannot reach the server");
    if (res.status === 304 && cached) {
      const hit = this.cache.get(key);
      if (!hit) throw new NetworkError("server answered not-modified but nothing is cached", true);
      return { value: decode<T>(hit.body), notModified: true };
    }
    if (res.body.length > MAX_RESPONSE_BYTES) throw new NetworkError(ERR_TOO_LARGE, true);
    const json = /^application\/json\b/i.test(res.headers["content-type"] ?? "");
    if (res.status < 200 || res.status > 299) throw this.errorFromBody(res, json);
    if (!json) throw new NetworkError(ERR_NOT_JSON, true);
    const value = decode<T>(res.body);
    const etag = res.headers["etag"];
    if (cached && etag) {
      if (this.cache.size >= ETAG_CACHE_SIZE) this.cache.delete(this.cache.keys().next().value as string);
      this.cache.set(key, { etag, body: res.body });
    }
    return { value, notModified: false };
  }

  private errorFromBody(res: HttpResponse, json: boolean): ApiError {
    let e: { code?: string; message?: string; requestId?: string } = {};
    if (json) { try { e = (JSON.parse(res.body) as { error?: typeof e }).error ?? {}; } catch { /* body is not an error envelope */ } }
    return newApiError(res.status, e.code ?? "", e.message ?? "", e.requestId || res.headers["x-request-id"] || "");
  }
}

function decode<T>(body: string): T {
  try { return JSON.parse(body) as T; } catch { throw new NetworkError("the server answer was not in the expected format", true); }
}
