// Scout engine: line -> parse -> batch -> validate -> outbox -> upload. Mirrors logger/internal/pipeline.
// No timers inside: the runner calls tick(); tests drive it with a fake clock.
import { Batcher } from "../core/batcher";
import { BadLineError, isContextLine, lineTime, parseLine } from "../core/parser";
import { validatePing } from "../core/validate";
import { ApiError, isAuth, isRetryable, redact } from "../net/errors";
import { MSG } from "./strings";
import type { PingResult } from "../net/client";
import type { Ping } from "../core/types";
import { Outbox } from "./outbox";

export type ScoutState = "idle" | "connecting" | "watching" | "uploading" | "paused" | "error";

export interface Uploader { postRaw(body: Uint8Array, signal?: AbortSignal): Promise<PingResult> }

export interface ScoutStatus {
  state: ScoutState; reason: string; running: boolean;
  lines: number; contacts: number; pingsSent: number; queued: number; dropped: number;
  lastSuccess: number; activity: string[];
}

export interface PipelineOptions {
  batcher: Batcher;
  outbox: Outbox;
  uploader: Uploader;
  now: () => number;
  /** While set, lines older than this (epoch ms) only update zone/map context. Start with the app's start time. */
  catchUpUntilMs?: number;
  /** The activity list, owned by the controller so it survives Stop and Start (Go keeps it on App). */
  activity?: string[];
  /** Outbox.dropped when this run began: the page shows drops per run, like Go's per-run queue. */
  droppedAtStart?: number;
}

/** One activity line: local HH:MM:SS, two spaces, the redacted message (app.Log). */
export function logLine(nowMs: number, msg: string): string {
  const d = new Date(nowMs), p = (n: number): string => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}  ${redact(msg)}`;
}
export function pushActivity(list: string[], nowMs: number, msg: string): void {
  list.push(logLine(nowMs, msg));
  if (list.length > ACTIVITY_MAX) list.splice(0, list.length - ACTIVITY_MAX);
}

export class KeyRejectedError extends Error { constructor() { super("the server rejected the API key"); this.name = "KeyRejectedError"; } }

export const BACKOFF_START_MS = 1_000;
export const BACKOFF_MAX_MS = 60_000;
export const ACTIVITY_MAX = 50;
const CATCH_UP_SLACK_MS = 2_000;

export class ScoutPipeline {
  private lines = 0;
  private pingsSent = 0;
  private lastSuccess = 0;
  private state: ScoutState = "watching";
  private reason = "";
  private activity: string[];
  private backoffMs = 0;
  private nextAttemptAt = 0;
  private catchingUp: boolean;
  private busy = false;

  constructor(private o: PipelineOptions) { this.catchingUp = o.catchUpUntilMs !== undefined; this.activity = o.activity ?? []; }

  /** The controller sets the first states (Go: app.setState). */
  setStatus(state: ScoutState, reason: string): void { this.state = state; this.reason = reason; }
  /** A log file was found: "Started." becomes "Reading the newest combat log." (app.noteFile). */
  fileOpened(): void { if (this.state === "watching") this.setStatus("uploading", MSG.reading); }

  get isCatchingUp(): boolean { return this.catchingUp; }
  /** A rotated (brand new) log has nothing old in it: stop skipping. */
  endCatchUp(): void { this.catchingUp = false; }

  /** Feed one raw log line. Bad lines are skipped silently; they are still counted as read. */
  feedLine(line: string): void {
    if (this.catchingUp) {
      const t = lineTime(line);
      if (t !== null && t >= (this.o.catchUpUntilMs as number) - CATCH_UP_SLACK_MS) this.catchingUp = false;
      else if (!isContextLine(line)) return;
    }
    this.lines++;
    try { this.o.batcher.apply(parseLine(line)); } catch (e) { if (!(e instanceof BadLineError)) throw e; }
  }

  /** One flush + drain pass. Throws KeyRejectedError when the server refuses the key. Re-entrant calls are ignored. */
  async tick(signal?: AbortSignal): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const p of this.o.batcher.flush(this.o.now())) await this.enqueue(p);
      await this.drain(signal);
    } finally { this.busy = false; }
  }

  /** Final drain attempt on stop, bounded by the caller's signal. */
  async finalFlush(signal?: AbortSignal): Promise<void> {
    this.nextAttemptAt = 0;
    try { await this.tick(signal); } catch { /* a rejected key is already in the status; any other failure is retried next run */ }
  }

  status(running: boolean, queued = this.o.outbox.length): ScoutStatus {
    return {
      state: running ? this.state : this.state === "error" ? "error" : "paused", reason: running || this.state === "error" ? this.reason : MSG.stopped, running,
      lines: this.lines, contacts: this.o.batcher.contactsSent, pingsSent: this.pingsSent,
      queued, dropped: this.o.outbox.dropped - (this.o.droppedAtStart ?? 0), lastSuccess: this.lastSuccess, activity: [...this.activity],
    };
  }

  log(msg: string): void { pushActivity(this.activity, this.o.now(), msg); }

  private async enqueue(p: Ping): Promise<void> {
    try { validatePing(p, this.o.now()); } catch {
      this.log(MSG.invalidBatch);                                      // no content, like Go
      return;
    }
    await this.o.outbox.push(new TextEncoder().encode(JSON.stringify(p)));
  }

  private async drain(signal?: AbortSignal): Promise<void> {
    for (;;) {
      if (this.o.now() < this.nextAttemptAt) return;
      const body = await this.o.outbox.peek();
      if (!body) return;
      try {
        await this.o.uploader.postRaw(body, signal);
        await this.o.outbox.pop();
        this.pingsSent++; this.lastSuccess = this.o.now(); this.backoffMs = 0; this.nextAttemptAt = 0;
        this.setStatus("uploading", MSG.reading);
      } catch (e) {
        if (isAuth(e)) { this.log("API key rejected"); this.setStatus("error", MSG.keyRejected); throw new KeyRejectedError(); }
        if (isRetryable(e)) {
          this.backoffMs = this.backoffMs === 0 ? BACKOFF_START_MS : Math.min(this.backoffMs * 2, BACKOFF_MAX_MS);
          this.nextAttemptAt = this.o.now() + this.backoffMs;
          this.setStatus("error", MSG.cantReach); this.log(MSG.cantReach);
          return;
        }
        await this.o.outbox.pop();                                       // permanent: drop, show the code only
        const ae = e instanceof ApiError ? e : undefined;
        this.log(`The server refused a batch (${ae?.code ?? "error"}${ae?.detail ? ": " + ae.detail : ""}).`);
      }
    }
  }
}
