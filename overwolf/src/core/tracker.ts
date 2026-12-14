// Turns events into contacts and fixes; hands out only what changed since the last flush.
// Mirrors internal/logparse/tracker. One owner, not for concurrent use.
import type { LogEvent, MapBounds, Unit } from "./parser";
import { Namer, isMine, kindOf, reactionOf } from "./units";
import { LIMITS, truncateRunes, type Chart, type Contact, type Fix, type Reaction } from "./types";

const APPROX_MAX_AGE_MS = 120_000;
const MIN_MOVE_PERCENT = 0.2;
const HEARTBEAT_MS = 30_000;
export const MAX_UNITS = 4096;
const EXPIRE_AFTER_MS = 15 * 60_000;
const MAP_MARGIN = 5;

interface TrackedUnit {
  guid: string; raw: string;
  reaction: Reaction; hasReact: boolean;
  last: number;
  fix: Fix | null;
  dirty: boolean;
  sent: Fix | null; sentAt: number; sentReact: Reaction; everSent: boolean;
}

export class Tracker {
  private units = new Map<string, TrackedUnit>();
  private maps = new Map<number, MapBounds>();
  private namer: Namer;
  private meGuid = "";
  private meRaw = "";
  private meFix: Fix | null = null;
  private zone = "";
  private eventCount = 0;

  constructor(realmSuffix = "") { this.namer = new Namer(realmSuffix); }

  get events(): number { return this.eventCount; }
  get realm(): string { return this.namer.realmSuffix; }
  /** Raw log name of the log owner ("" until a line carries the mine flag). */
  get owner(): string { return this.meRaw; }
  get size(): number { return this.units.size; }

  apply(ev: LogEvent): void {
    this.eventCount++;
    if (ev.type === "ZONE_CHANGE") { if (ev.zone !== "") this.zone = ev.zone; return; }
    if (ev.type === "MAP_CHANGE") { if (ev.map) this.maps.set(ev.map.id, ev.map); return; }
    this.touch(ev.src, ev.time);
    this.touch(ev.dst, ev.time);
    const infoGuid = this.applyInfo(ev);
    this.applyApprox(ev, infoGuid);
    if (this.units.size > MAX_UNITS) this.expire(ev.time);
  }

  private touch(pu: Unit, at: number): void {
    if (pu.guid === "" || kindOf(pu.guid) !== "player") return;
    let u = this.units.get(pu.guid);
    if (!u) {
      u = { guid: pu.guid, raw: "", reaction: "neutral", hasReact: false, last: 0, fix: null, dirty: false,
        sent: null, sentAt: 0, sentReact: "neutral", everSent: false };
      this.units.set(pu.guid, u);
    }
    if (pu.name !== "") { u.raw = pu.name; this.namer.observe(pu.name); }
    const r = reactionOf(pu.flags);
    if (r !== "unknown") { u.reaction = r === "friendly" ? "friendly" : r === "hostile" ? "hostile" : "neutral"; u.hasReact = true; u.dirty = true; }
    if (isMine(pu.flags)) { this.meGuid = pu.guid; if (pu.name !== "") this.meRaw = pu.name; }
    if (at > u.last) { u.last = at; u.dirty = true; }
  }

  private applyInfo(ev: LogEvent): string {
    const info = ev.info;
    if (!info || !info.hasPos) return "";
    const u = this.units.get(info.guid);
    if (!u) return "";
    const f = this.toFix(ev.time, info.mapId, info.x, info.y, "exact");
    if (!f) return "";
    u.fix = f; u.dirty = true;
    if (info.guid === this.meGuid) this.meFix = f;
    return info.guid;
  }

  private applyApprox(ev: LogEvent, infoGuid: string): void {
    const me = this.meFix;
    if (!me || Math.abs(ev.time - me.t) >= APPROX_MAX_AGE_MS) return;
    for (const pu of [ev.src, ev.dst]) {
      const u = this.units.get(pu.guid);
      if (!u || pu.guid === this.meGuid || pu.guid === infoGuid) continue;
      const f: Fix = { ...me, t: ev.time, kind: "approx" };
      if (u.fix && u.fix.kind === "exact" && f.t - u.fix.t < APPROX_MAX_AGE_MS / 4) continue; // recent exact beats a guess
      u.fix = f; u.dirty = true;
    }
  }

  private toFix(at: number, mapId: number, x: number, y: number, kind: Fix["kind"]): Fix | null {
    const m = this.maps.get(mapId);
    if (!m || m.x1 === m.x0 || m.y1 === m.y0) return null;
    const px = ((m.y1 - y) / (m.y1 - m.y0)) * 100;
    const py = ((m.x1 - x) / (m.x1 - m.x0)) * 100;
    if (Number.isNaN(px) || Number.isNaN(py) || px < -MAP_MARGIN || px > 100 + MAP_MARGIN || py < -MAP_MARGIN || py > 100 + MAP_MARGIN) return null;
    return { t: at, mapId, x: clamp(px), y: clamp(py), kind };
  }

  private expire(now: number): void {
    for (const [g, u] of this.units) if (now - u.last > EXPIRE_AFTER_MS && g !== this.meGuid) this.units.delete(g);
    while (this.units.size > MAX_UNITS) {
      let oldest: TrackedUnit | null = null;
      for (const u of this.units.values()) if (!oldest || u.last < oldest.last) oldest = u;
      if (!oldest) break;
      this.units.delete(oldest.guid);
    }
  }

  /** Map rectangles for the given ids in the 0..100 percent space fixes use, named by zone. */
  charts(ids: Iterable<number>): Chart[] {
    const out: Chart[] = [];
    for (const id of ids) {
      const m = this.maps.get(id);
      if (!m) continue;
      const zone = m.name || this.zone || "Unknown";
      out.push({ mapId: id, zone: truncateRunes(zone, LIMITS.maxZoneRunes), x0: 0, y0: 0, x1: 100, y1: 100 });
    }
    return out;
  }

  /** Contacts worth sending now, at most one fix each, sorted by GUID so pings are deterministic. */
  flush(now: number): Contact[] {
    const out: Contact[] = [];
    for (const u of this.units.values()) {
      if (!u.dirty || !u.fix || !u.hasReact) continue;
      u.dirty = false;
      const name = truncateRunes(this.namer.display(u.raw), LIMITS.maxNameRunes);
      if (name.trim() === "" || u.guid === "") continue;
      if (u.everSent && u.sent && u.reaction === u.sentReact && u.fix.mapId === u.sent.mapId &&
        moved(u.sent, u.fix) < MIN_MOVE_PERCENT && now - u.sentAt < HEARTBEAT_MS) continue;
      u.sent = u.fix; u.sentAt = now; u.sentReact = u.reaction; u.everSent = true;
      out.push({ guid: u.guid, name, raw: truncateRunes(u.raw, LIMITS.maxRawRunes), reaction: u.reaction, lastSeen: u.last, fixes: [u.fix] });
    }
    return out.sort((a, b) => (a.guid < b.guid ? -1 : a.guid > b.guid ? 1 : 0));
  }
}

const clamp = (v: number): number => Math.round(Math.min(100, Math.max(0, v)) * 100) / 100;
const moved = (a: Fix, b: Fix): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
