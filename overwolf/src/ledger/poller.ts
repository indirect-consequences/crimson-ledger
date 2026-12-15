// Sweep loop with backoff. Mirrors viewer/internal/data/poller.go. Never pauses while the window is hidden.
import { isAuth, safeMessage } from "../net/errors";
import type { SweepResult } from "../net/client";
import type { Ruleset } from "../core/types";

export type PollState = "connecting" | "ok" | "error" | "authFailed";

export const MIN_INTERVAL_MS = 5_000;
export const MAX_BACKOFF_MS = 120_000;
export const JITTER = 0.1;
export const MAX_AGE_SEC = 900;

export interface Sweeper { sweep(p: { ruleset?: Ruleset; maxAgeSec?: number }, signal?: AbortSignal): Promise<SweepResult> }

export interface PollerOptions {
  client: Sweeper;
  ruleset: () => Ruleset;           // read each sweep so a ruleset change applies without rebuilding
  intervalMs?: number;
  publish: (r: SweepResult) => void;
  onState?: (s: PollState, message: string, err?: unknown) => void;
  random?: () => number;
}

/** Next wait: the interval doubled per consecutive failure up to 120 s, +-10 % jitter. */
export function nextDelay(intervalMs: number, failures: number, rnd: () => number): number {
  const base = Math.min(intervalMs * 2 ** failures, MAX_BACKOFF_MS);
  return Math.round(base * (1 + (rnd() * 2 - 1) * JITTER));
}

export class Poller {
  private failures = 0;
  private state: PollState = "connecting";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = true;
  private inflight: AbortController | undefined;
  private interval: number;

  constructor(private o: PollerOptions) { this.interval = Math.max(o.intervalMs ?? MIN_INTERVAL_MS, MIN_INTERVAL_MS); }

  get current(): PollState { return this.state; }

  start(): void { if (!this.stopped) return; this.stopped = false; void this.loop(); }
  stop(): void { this.stopped = true; clearTimeout(this.timer); this.inflight?.abort(); }
  /** Sweep now (ruleset change, settings saved). */
  wake(): void { if (this.stopped) return; clearTimeout(this.timer); this.inflight?.abort(); void this.loop(); }

  /** One sweep; returns the delay before the next one, or null when polling must stop for good. */
  async once(): Promise<number | null> {
    this.inflight = new AbortController();
    try {
      const r = await this.o.client.sweep({ ruleset: this.o.ruleset(), maxAgeSec: MAX_AGE_SEC }, this.inflight.signal);
      const changed = this.state !== "ok";
      this.failures = 0;
      this.set("ok", "");
      if (!r.notModified || changed) this.o.publish(r);
      return nextDelay(this.interval, 0, this.o.random ?? Math.random);
    } catch (e) {
      if (this.stopped || (e instanceof DOMException && e.name === "AbortError")) return null;
      if (isAuth(e)) { this.set("authFailed", safeMessage(e), e); return null; }
      this.failures++;
      this.set("error", safeMessage(e), e);
      return nextDelay(this.interval, this.failures, this.o.random ?? Math.random);
    }
  }

  private async loop(): Promise<void> {
    const delay = await this.once();
    if (delay === null || this.stopped) return;
    this.timer = setTimeout(() => { void this.loop(); }, delay);
  }

  /** Go publishes a state only when it changes (and every failure); a steady "ok" is silent. */
  private set(s: PollState, msg: string, err?: unknown): void {
    const changed = s !== this.state;
    this.state = s;
    if (changed || s === "error" || s === "authFailed") this.o.onState?.(s, msg, err);
  }
}
