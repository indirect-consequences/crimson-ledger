// Scout engine: line -> parse -> batch -> validate -> outbox -> upload. Mirrors logger/internal/pipeline.
// No timers inside: the runner calls tick(); tests drive it with a fake clock.
import { Batcher } from "../core/batcher";
import { BadLineError, isContextLine, lineTime, parseLine } from "../core/parser";
import { validatePing } from "../core/validate";
import { isAuth, isRetryable, redact, safeMessage } from "../net/errors";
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
  private activity: string[] = [];
  private backoffMs = 0;
  private nextAttemptAt = 0;
  private catchingUp: boolean;
  private busy = false;

  constructor(private o: PipelineOptions) { this.catchingUp = o.catchUpUntilMs !== undefined; }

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
    try { await this.tick(signal); } catch (e) { if (!(e instanceof KeyRejectedError)) this.log("final upload failed"); }
  }

  status(running: boolean, queued = this.o.outbox.length): ScoutStatus {
    return {
      state: running ? this.state : this.state === "error" ? "error" : "paused", reason: this.reason, running,
      lines: this.lines, contacts: this.o.batcher.contactsSent, pingsSent: this.pingsSent,
      queued, dropped: this.o.outbox.dropped, lastSuccess: this.lastSuccess, activity: [...this.activity],
    };
  }

  log(msg: string): void {
    this.activity.push(`${new Date(this.o.now()).toISOString().slice(11, 19)} ${redact(msg)}`);
    if (this.activity.length > ACTIVITY_MAX) this.activity.splice(0, this.activity.length - ACTIVITY_MAX);
  }

  private async enqueue(p: Ping): Promise<void> {
    try { validatePing(p, this.o.now()); } catch (e) {
      this.log(`skipped an invalid batch (${(e as { path?: string }).path ?? "unknown field"})`); // path only, never content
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
        const res = await this.o.uploader.postRaw(body, signal);
        await this.o.outbox.pop();
        this.pingsSent++; this.lastSuccess = this.o.now(); this.backoffMs = 0; this.nextAttemptAt = 0;
        this.state = "uploading"; this.reason = "";
        if (res.duplicate) this.log("server already had a batch (duplicate)");
      } catch (e) {
        if (isAuth(e)) { this.state = "error"; this.reason = "The server rejected the API key"; this.log(this.reason); throw new KeyRejectedError(); }
        if (isRetryable(e)) {
          this.backoffMs = this.backoffMs === 0 ? BACKOFF_START_MS : Math.min(this.backoffMs * 2, BACKOFF_MAX_MS);
          this.nextAttemptAt = this.o.now() + this.backoffMs;
          this.state = "error"; this.reason = "Can't reach the server";
          this.log(`${this.reason}; retrying in ${Math.round(this.backoffMs / 1000)} s`);
          return;
        }
        await this.o.outbox.pop();                                       // permanent: drop, show the code only
        this.log(`server refused a batch (${(e as { code?: string }).code ?? safeMessage(e).slice(0, 40)})`);
      }
    }
  }
}
