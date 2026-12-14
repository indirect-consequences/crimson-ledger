// Wire types. Mirrors internal/domain/types.go and limits.go; the server contract is unchanged.

export type Reaction = "friendly" | "hostile" | "neutral";
export type Ruleset = "normal" | "pvp" | "rp" | "rppvp";
export type FixKind = "exact" | "approx";

export const REACTIONS: readonly Reaction[] = ["friendly", "hostile", "neutral"];
export const RULESETS: readonly Ruleset[] = ["normal", "pvp", "rp", "rppvp"];
export const FIX_KINDS: readonly FixKind[] = ["exact", "approx"];

export interface Fix { t: number; mapId: number; x: number; y: number; kind: FixKind; layer?: string }
export interface Contact { guid: string; name: string; raw: string; reaction: Reaction; lastSeen: number; fixes: Fix[] }
export interface Chart { mapId: number; zone: string; x0: number; y0: number; x1: number; y1: number }
export interface Kill { t: number; killer: string; victim: string; mapId: number; layer?: string }
export interface Ping {
  batchId: string; source: string; ruleset: Ruleset; sentAt: number;
  contacts: Contact[]; charts: Chart[]; kills: Kill[]; layer?: string;
}
export interface SweepContact {
  guid: string; name: string; reaction: Reaction; lastSeen: number;
  mapId: number; x: number; y: number; kind: FixKind; layer?: string;
}
export interface KillTotal { guid: string; name: string; kills: number; lastKill: number }

export const LIMITS = {
  maxContacts: 200,
  maxFixesPerContact: 50,
  maxCharts: 50,
  maxKills: 200,
  maxNameRunes: 24,
  maxRawRunes: 64,
  maxSourceLen: 32,
  maxZoneRunes: 64,
  maxCoord: 100,
  maxFixAgeMs: 24 * 3600_000,
  maxFixFutureMs: 5 * 60_000,
  maxClockSkewMs: 10 * 60_000,
} as const;

/** Count Unicode code points (Go's utf8.RuneCountInString). */
export function runeCount(s: string): number {
  let n = 0;
  for (const _ of s) { void _; n++; }
  return n;
}

export function truncateRunes(s: string, max: number): string {
  const r = Array.from(s);
  return r.length > max ? r.slice(0, max).join("") : s;
}
