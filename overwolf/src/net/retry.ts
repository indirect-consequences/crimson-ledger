// Retry policy: 5 attempts, 0.5 s doubled with +-30 % jitter, Retry-After honoured and capped at 60 s.
import { NetworkError, retryableStatus } from "./errors";

export const MAX_ATTEMPTS = 5;
export const BASE_BACKOFF_MS = 500;
export const MAX_RETRY_AFTER_MS = 60_000;
export const JITTER_SPAN = 0.3;

export const backoff = (attempt: number, jitter: number): number => BASE_BACKOFF_MS * 2 ** attempt * (1 + jitter);

/** Whole seconds or an HTTP date, capped. null when absent or unparseable. */
export function parseRetryAfter(h: string | undefined, nowMs: number): number | null {
  if (!h) return null;
  let d: number;
  if (/^\d+$/.test(h.trim())) d = Number(h) * 1000;
  else {
    const t = Date.parse(h);
    if (Number.isNaN(t)) return null;
    d = t - nowMs;
  }
  return Math.min(Math.max(d, 0), MAX_RETRY_AFTER_MS);
}

export type Decision = { retry: false } | { retry: true; waitMs: number };

/** Decide after one attempt: `status` when a response arrived, otherwise `err`. attempt counts from 0. */
export function classify(status: number, err: unknown, attempt: number, retryAfter: string | undefined, nowMs: number, rnd: () => number): Decision {
  if (attempt >= MAX_ATTEMPTS - 1) return { retry: false };
  if (err) {
    if (err instanceof NetworkError && err.permanent) return { retry: false };
    if (err instanceof DOMException && err.name === "AbortError") return { retry: false };
  } else if (!retryableStatus(status)) return { retry: false };
  const ra = err ? null : parseRetryAfter(retryAfter, nowMs);
  if (ra !== null) return { retry: true, waitMs: ra };
  return { retry: true, waitMs: backoff(attempt, (rnd() * 2 - 1) * JITTER_SPAN) };
}
