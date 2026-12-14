// Pure view models for the Ledger pane. Ported from viewer/web/list.js and radar.js (projection and hit test).
import type { Chart, KillTotal, Reaction, SweepContact } from "../core/types";

const ORDER: Reaction[] = ["hostile", "neutral", "friendly"];

/** Group by reaction (hostile first), each group most recently seen first. */
export function group(contacts: SweepContact[]): SweepContact[] {
  return ORDER.flatMap((r) => contacts.filter((c) => c.reaction === r).sort((a, b) => b.lastSeen - a.lastSeen || a.name.localeCompare(b.name)));
}

export function age(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60}m`;
}

/** Auto map: the most recent hostile contact's map, else the most recent contact's, else 0. */
export function autoMap(contacts: SweepContact[]): number {
  const pick = (l: SweepContact[]) => l.reduce<SweepContact | null>((b, c) => (!b || c.lastSeen > b.lastSeen ? c : b), null);
  return (pick(contacts.filter((c) => c.reaction === "hostile")) ?? pick(contacts))?.mapId ?? 0;
}

export interface MapRow { mapId: number; zone: string; count: number; active: boolean }

/** Maps with contacts first (most first), then empty maps by name. */
export function mapOptions(charts: Chart[], contacts: SweepContact[]): MapRow[] {
  const counts = new Map<number, number>();
  for (const c of contacts) counts.set(c.mapId, (counts.get(c.mapId) ?? 0) + 1);
  return charts
    .map((ch) => ({ mapId: ch.mapId, zone: ch.zone, count: counts.get(ch.mapId) ?? 0, active: counts.has(ch.mapId) }))
    .sort((a, b) => Number(b.active) - Number(a.active) || b.count - a.count || a.zone.localeCompare(b.zone));
}

export interface Filters { text: string; hideFriendly: boolean; staleMinutes: number; layer?: string }

export function applyFilters(contacts: SweepContact[], f: Filters, now: number): SweepContact[] {
  const q = normalizeName(f.text);
  return contacts.filter((c) =>
    (!f.layer || c.layer === f.layer) &&
    (!f.hideFriendly || c.reaction !== "friendly") &&
    (f.staleMinutes <= 0 || now - c.lastSeen <= f.staleMinutes * 60_000) &&
    (q === "" || normalizeName(c.name).includes(q)));
}

const FOLD = new Map<string, string>();
for (const [to, froms] of Object.entries({ a: "àáâãäåāăą", c: "çćĉċč", e: "èéêëēĕėęě", i: "ìíîïĩīĭįı", n: "ñńņň", o: "òóôõöøōŏő", s: "śŝşš", u: "ùúûüũūŭůűų", y: "ýÿŷ", z: "źżž" })) {
  for (const ch of froms) FOLD.set(ch, to);
}
/** Search key: lowercase, accents folded, whitespace collapsed (mirrors domain.NormalizeName). */
export function normalizeName(s: string): string {
  const stripped = s.toLowerCase().normalize("NFD").replace(/\p{Mn}/gu, "");
  return Array.from(stripped, (ch) => FOLD.get(ch) ?? ch).join("").split(/\s+/).filter(Boolean).join(" ");
}

/** Image key for a zone name: lowercase [a-z0-9] only (mirrors maps.Normalize). */
export const zoneKey = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");

export interface View { w: number; h: number; orientation: 0 | 90 | 180 | 270 }

/** Percent (0..100) on the map to canvas pixels. */
export function project(x: number, y: number, v: View): { px: number; py: number } {
  const fx = x / 100, fy = y / 100;
  switch (v.orientation) {
    case 90: return { px: (1 - fy) * v.w, py: fx * v.h };
    case 180: return { px: (1 - fx) * v.w, py: (1 - fy) * v.h };
    case 270: return { px: fy * v.w, py: (1 - fx) * v.h };
    default: return { px: fx * v.w, py: fy * v.h };
  }
}

/** The contact nearest to a canvas point within `radius` px, or null. */
export function hitTest(contacts: SweepContact[], px: number, py: number, v: View, radius = 10): SweepContact | null {
  let best: SweepContact | null = null, bd = radius * radius;
  for (const c of contacts) {
    const p = project(c.x, c.y, v);
    const d = (p.px - px) ** 2 + (p.py - py) ** 2;
    if (d <= bd) { best = c; bd = d; }
  }
  return best;
}

export function bountyRows(r: KillTotal[]): Array<{ rank: number; name: string; kills: number; last: number }> {
  return [...r].sort((a, b) => b.kills - a.kills || b.lastKill - a.lastKill || a.name.localeCompare(b.name))
    .map((k, i) => ({ rank: i + 1, name: k.name, kills: k.kills, last: k.lastKill }));
}

export const REACTION_COLOR: Record<Reaction, string> = { hostile: "#e5484d", friendly: "#46a758", neutral: "#e5b800" };

export interface LayerOption { key: string; label: string; count: number; lastSeen: number }

/** Every layer seen, labelled "Layer N" by ascending (serverId, zoneUid) so labels are stable between refreshes. */
export function layerOptions(contacts: SweepContact[]): LayerOption[] {
  const m = new Map<string, LayerOption>();
  for (const c of contacts) {
    if (!c.layer) continue;
    const o = m.get(c.layer) ?? { key: c.layer, label: "", count: 0, lastSeen: 0 };
    o.count++; o.lastSeen = Math.max(o.lastSeen, c.lastSeen);
    m.set(c.layer, o);
  }
  const num = (k: string): [number, number] => { const [a = "0", b = "0"] = k.split("-"); return [Number(a), Number(b)]; };
  const sorted = [...m.values()].sort((a, b) => { const [a1, a2] = num(a.key), [b1, b2] = num(b.key); return a1 - b1 || a2 - b2; });
  sorted.forEach((o, i) => { o.label = `Layer ${i + 1}`; });
  return sorted.sort((a, b) => b.lastSeen - a.lastSeen || a.label.localeCompare(b.label, undefined, { numeric: true }));
}

/** Typing "3", "layer 3", "11" or "6835-11" narrows the layer list (label, key or zone uid). */
export function matchLayers(opts: LayerOption[], query: string): LayerOption[] {
  const q = normalizeName(query);
  if (q === "") return opts;
  return opts.filter((o) => normalizeName(o.label).includes(q) || o.key.includes(q.replace(/\s+/g, "")) || (o.key.split("-")[1] ?? "") === q);
}
