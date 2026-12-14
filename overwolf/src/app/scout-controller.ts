// Owns Scout's lifetime: settings -> client -> outbox -> pipeline -> tail. Lives in the background window so it keeps
// running whichever app tile is shown and even when the desktop window is closed.
import { Batcher } from "../core/batcher";
import { ApiClient, type Transport } from "../net/client";
import { isAuth, safeMessage } from "../net/errors";
import { Outbox, type OutboxStore } from "../scout/outbox";
import { KeyRejectedError, ScoutPipeline, type ScoutStatus, type Uploader } from "../scout/pipeline";
import { LogTail } from "../scout/tail";
import { CANDIDATE_LOG_DIRS } from "../scout/logfiles";
import type { IoPort } from "../platform/ports";
import type { SettingsStore } from "./settings";
import { generateAndStore, type KeyApi } from "./keygen";

export interface ScoutApi extends Uploader { check(signal?: AbortSignal): Promise<void> }

export interface ScoutDeps {
  settings: SettingsStore;
  io: IoPort;
  outboxStore: OutboxStore;
  makeClient: (serverUrl: string, apiKey: string) => ScoutApi;
  now: () => number;
  randomBytes: (n: number) => Uint8Array;
  setTimer?: (fn: () => void, ms: number) => () => void;
}

export type Result = { ok: true } | { ok: false; message: string };

export function clientFactory(transport: Transport, gzip: (b: Uint8Array) => Promise<Uint8Array>): (u: string, k: string) => ApiClient {
  return (serverUrl, apiKey) => new ApiClient({ baseUrl: serverUrl, apiKey, transport, gzip, userAgent: "crimson-overwolf-scout/1.0" });
}

const defaultTimer = (fn: () => void, ms: number): (() => void) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); };

export class ScoutController {
  private pipeline: ScoutPipeline | undefined;
  private tail: LogTail | undefined;
  private cancelTimer: (() => void) | undefined;
  private running = false;
  private starting = false;
  private outbox: Outbox | undefined;
  private lastError = "";
  private tailMsg = "";

  constructor(private d: ScoutDeps) {}

  status(): ScoutStatus {
    if (!this.pipeline) {
      return { state: this.lastError ? "error" : "idle", reason: this.lastError, running: false, lines: 0, contacts: 0, pingsSent: 0,
        queued: this.outbox?.length ?? 0, dropped: this.outbox?.dropped ?? 0, lastSuccess: 0, activity: [] };
    }
    const s = this.pipeline.status(this.running);
    if (this.running && s.state !== "error" && this.tailMsg) s.reason = this.tailMsg;
    return s;
  }

  autoStartWanted(): boolean { const s = this.d.settings.scout(); return s.autoStart && s.apiKey !== "" && s.serverUrl !== ""; }

  async testConnection(): Promise<Result> {
    const s = this.d.settings.scout();
    if (!s.serverUrl || !s.apiKey) return { ok: false, message: "Enter the server address and API key first." };
    try {
      const c = this.d.makeClient(s.serverUrl, s.apiKey);
      const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 10_000);
      try { await c.check(ac.signal); } finally { clearTimeout(t); }
      return { ok: true };
    } catch (e) { return { ok: false, message: safeMessage(e) }; }
  }

  async generateKey(): Promise<Result> {
    const s = this.d.settings.scout();
    if (!s.serverUrl) return { ok: false, message: "Enter the server address first." };
    let c: ScoutApi & Partial<KeyApi>;
    try { c = this.d.makeClient(s.serverUrl, s.apiKey); } catch (e) { return { ok: false, message: safeMessage(e) }; }
    if (!c.generateKey) return { ok: false, message: "This client cannot generate keys." };
    const r = await generateAndStore("scout", c as KeyApi, this.d.settings, this.d.settings.shell().installId.slice(0, 6) || "scout");
    return r.ok ? { ok: true } : r;
  }

  async start(): Promise<Result> {
    if (this.running || this.starting) return { ok: true };
    this.starting = true;
    try {
      const s = this.d.settings.scout();
      if (!s.serverUrl || !s.apiKey) return this.fail("Enter the server address and API key in Settings.");
      let client: ScoutApi;
      try { client = this.d.makeClient(s.serverUrl, s.apiKey); } catch (e) { return this.fail(safeMessage(e)); }
      const dir = s.logsDir || await this.discover();
      if (!dir) return this.fail("Pick the combat log folder (World of Warcraft\\_retail_\\Logs).");
      this.lastError = "";
      const outbox = this.outbox ??= await Outbox.open(this.d.outboxStore);
      const pipeline = this.pipeline = new ScoutPipeline({
        batcher: new Batcher({ ruleset: s.ruleset, installId: this.d.settings.shell().installId, randomBytes: this.d.randomBytes }),
        outbox, uploader: client, now: this.d.now, catchUpUntilMs: this.d.now(),
      });
      pipeline.log("Connecting");
      try {                                                             // only an auth failure aborts; unreachable just retries
        const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 10_000);
        try { await client.check(ac.signal); } finally { clearTimeout(t); }
      } catch (e) {
        if (isAuth(e)) return this.fail("The server rejected the API key.");
        pipeline.log("Server not reachable yet; will keep trying");
      }
      this.running = true;
      this.tail = new LogTail({
        io: this.d.io, dir,
        onLine: (line, fileIsNew) => { if (fileIsNew && pipeline.isCatchingUp) pipeline.endCatchUp(); pipeline.feedLine(line); },
        onStatus: (m) => { this.tailMsg = m; pipeline.log(m); },
      });
      await this.tail.start();
      this.loop(s.uploadIntervalMs);
      return { ok: true };
    } finally { this.starting = false; }
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.cancelTimer?.();
    this.tail?.stop();
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 3_000);
    try { await this.pipeline?.finalFlush(ac.signal); } finally { clearTimeout(t); }
  }

  private fail(message: string): Result { this.lastError = message; return { ok: false, message }; }

  private async discover(): Promise<string> {
    for (const d of CANDIDATE_LOG_DIRS) if (await this.d.io.exists(d)) return d;
    return "";
  }

  private loop(everyMs: number): void {
    const timer = this.d.setTimer ?? defaultTimer;
    const step = async (): Promise<void> => {
      if (!this.running || !this.pipeline) return;
      try { await this.pipeline.tick(); }
      catch (e) {
        if (e instanceof KeyRejectedError) { this.running = false; this.tail?.stop(); this.lastError = "The server rejected the API key."; return; }
        this.pipeline.log("Unexpected error; continuing");
      }
      this.cancelTimer = timer(() => { void step(); }, everyMs);
    };
    this.cancelTimer = timer(() => { void step(); }, everyMs);
  }
}
