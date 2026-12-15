// Owns Scout's lifetime: settings -> client -> outbox -> pipeline -> tail. Lives in the background window so it keeps
// running whichever app tile is shown and even when the desktop window is closed.
import { Batcher } from "../core/batcher";
import { ApiClient, type Transport } from "../net/client";
import { failure, isAuth, redact, safeMessage, type Failure } from "../net/errors";
import { NEW_BASE_MSG } from "../net/server-url";
import { Outbox, type OutboxStore } from "../scout/outbox";
import { KeyRejectedError, ScoutPipeline, pushActivity, type ScoutState, type ScoutStatus, type Uploader } from "../scout/pipeline";
import { MSG } from "../scout/strings";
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

export type Result = { ok: true } | Failure;

export function clientFactory(transport: Transport, gzip: (b: Uint8Array) => Promise<Uint8Array>): (u: string, k: string) => ApiClient {
  return (serverUrl, apiKey) => new ApiClient({ baseUrl: serverUrl, apiKey, transport, gzip, userAgent: "crimson-overwolf-scout/1.0" });
}

const defaultTimer = (fn: () => void, ms: number): (() => void) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); };
const within = (ms: number): AbortSignal => AbortSignal.timeout(ms);

export class ScoutController {
  private pipeline: ScoutPipeline | undefined;
  private tail: LogTail | undefined;
  private cancelTimer: (() => void) | undefined;
  private running = false;
  private startPromise: Promise<Result> | undefined;
  private outbox: Outbox | undefined;
  private activity: string[] = [];               // survives Stop and Start, like Go's App.activity
  private droppedAtStart = 0;
  private lastHint = "";
  /** Why a start was refused (idle or error) or that it is checking the server: Go's app.setState before a pipeline runs. */
  private override: { state: ScoutState; reason: string } | undefined;

  constructor(private d: ScoutDeps) {}

  status(): ScoutStatus {
    const s: ScoutStatus = this.pipeline ? this.pipeline.status(this.running)
      : { state: "idle", reason: MSG.needSettings, running: false, lines: 0, contacts: 0, pingsSent: 0, queued: this.outbox?.length ?? 0, dropped: 0, lastSuccess: 0, activity: [...this.activity] };
    if (this.override) { s.state = this.override.state; s.reason = this.override.reason; }
    return s;
  }

  /** logger.json asks for it and a key is saved (app.AutoStartWanted). */
  autoStartWanted(): boolean { const s = this.d.settings.scout(); return s.autoStart && s.apiKey !== ""; }

  private log(msg: string): void { pushActivity(this.activity, this.d.now(), msg); }

  async testConnection(): Promise<Result> {
    const s = this.d.settings.scout();
    if (!s.serverUrl) return { ok: false, message: NEW_BASE_MSG };
    let c: ScoutApi;
    try { c = this.d.makeClient(s.serverUrl, s.apiKey); } catch (e) { return failure(e); }
    try { await c.check(within(10_000)); return { ok: true }; }
    catch (e) { return { ok: false, message: redact(`could not reach the server: ${safeMessage(e)}`) }; }
  }

  async generateKey(): Promise<Result> {
    const s = this.d.settings.scout();
    if (!s.serverUrl) return { ok: false, message: NEW_BASE_MSG };
    let c: ScoutApi & Partial<KeyApi>;
    try { c = this.d.makeClient(s.serverUrl, s.apiKey); } catch (e) { return failure(e); }
    if (!c.generateKey) return { ok: false, message: "This client cannot generate keys." };
    const r = await generateAndStore("scout", c as KeyApi, this.d.settings, "crimson");
    return r.ok ? { ok: true } : r;
  }

  /** A second caller while a start is in flight gets that start's answer (Go: startMu). */
  start(): Promise<Result> {
    if (this.running) return Promise.resolve({ ok: true });
    this.startPromise ??= this.doStart().finally(() => { this.startPromise = undefined; });
    return this.startPromise;
  }

  private fail(state: ScoutState, message: string): Result { this.override = { state, reason: message }; return { ok: false, message }; }

  private async doStart(): Promise<Result> {
    const s = this.d.settings.scout();
    const dir = s.logsDir || await this.discover();
    if (!dir) return this.fail("idle", MSG.needLogsDir);
    try { await this.d.io.dir(dir); } catch { return this.fail("idle", MSG.badLogsDir); }
    if (!s.serverUrl) return this.fail("idle", NEW_BASE_MSG);
    let client: ScoutApi;
    try { client = this.d.makeClient(s.serverUrl, s.apiKey); } catch (e) { return this.fail("idle", safeMessage(e)); }
    this.override = { state: "connecting", reason: MSG.checking };
    try {
      let unreachable = false;
      try { await client.check(within(10_000)); }
      catch (e) { if (isAuth(e)) return this.fail("error", MSG.keyRejected); unreachable = true; }   // only a rejected key stops the start
      const outbox = this.outbox ??= await Outbox.open(this.d.outboxStore);
      this.droppedAtStart = outbox.dropped;
      const pipeline = this.pipeline = new ScoutPipeline({
        batcher: new Batcher({ ruleset: s.ruleset, installId: this.d.settings.shell().installId, randomBytes: this.d.randomBytes }),
        outbox, uploader: client, now: this.d.now, catchUpUntilMs: this.d.now(), activity: this.activity, droppedAtStart: this.droppedAtStart,
      });
      if (unreachable) pipeline.log(MSG.noServerYet);
      pipeline.setStatus("watching", MSG.started);
      this.override = undefined;
      this.running = true;
      this.lastHint = "";
      pipeline.log(MSG.started);
      if (s.serverUrl.startsWith("http://")) pipeline.log(MSG.insecureLan);
      this.tail = new LogTail({
        io: this.d.io, dir,
        onLine: (line, fileIsNew) => { if (fileIsNew && pipeline.isCatchingUp) pipeline.endCatchUp(); pipeline.feedLine(line); },
        onFile: (name) => { this.lastHint = ""; pipeline.log("Reading " + name); pipeline.fileOpened(); },
        // Overwolf-only hints ("No combat log yet ..."): logged when they change, so the 5 s re-check does not flood the list.
        onStatus: (m) => { if (m.startsWith("Following ") || m === this.lastHint) return; this.lastHint = m; pipeline.log(m); },
      });
      await this.tail.start();
      this.loop(s.uploadIntervalMs);
      return { ok: true };
    } catch (e) {
      this.running = false; this.cancelTimer?.(); this.tail?.stop();
      return this.fail("error", safeMessage(e));
    }
  }

  async stop(): Promise<void> {
    const pipeline = this.pipeline;
    if (!this.running || !pipeline) return;
    this.running = false;
    this.cancelTimer?.();
    this.tail?.stop();
    try { await pipeline.finalFlush(within(3_000)); } catch { /* bounded by the signal */ }
    this.logDropped();
    const st = pipeline.status(false);
    if (st.state === "error" && st.reason === MSG.keyRejected) pipeline.log(MSG.keyRejected); else pipeline.setStatus("paused", MSG.stopped);
    pipeline.log(MSG.stopped);
  }

  private logDropped(): void {
    const n = (this.outbox?.dropped ?? 0) - this.droppedAtStart;
    if (n > 0) this.log(MSG.dropped(n));
  }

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
        if (e instanceof KeyRejectedError) {
          this.running = false; this.tail?.stop();
          this.logDropped(); this.pipeline.log(MSG.keyRejected);
          return;
        }
        this.pipeline.log("Unexpected error; continuing");
      }
      this.cancelTimer = timer(() => { void step(); }, everyMs);
    };
    this.cancelTimer = timer(() => { void step(); }, everyMs);
  }
}
