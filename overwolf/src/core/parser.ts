// Turns lines of the WoW advanced combat log into events. Mirrors internal/logparse/parser/parser.go.
//
// Layout: f[0]=event f[1..4]=src guid,name,flags,raidflags f[5..8]=dst ..., then the event PREFIX params
// (SWING_*: 0, SPELL_*/RANGE_*/DAMAGE_*: 3, ENVIRONMENTAL_*: 1), then an advanced 19-field block, then SUFFIX params.
// adv: 0 guid, 1 owner, 2 hp, 3 maxhp, ..., 14 X, 15 Y, 16 uiMapID, 17 facing, 18 level
import { kindOf } from "./units";

export interface Unit { guid: string; name: string; flags: number; raidFlags: number }
export interface Info {
  guid: string; owner: string; hp: number; maxHp: number; hasHp: boolean;
  x: number; y: number; mapId: number; facing: number; level: number; hasPos: boolean;
}
export interface MapBounds { id: number; name: string; x0: number; x1: number; y0: number; y1: number }

export interface LogEvent {
  time: number;            // epoch ms (UTC)
  type: string;
  src: Unit; dst: Unit;
  info: Info | null;
  amount: number; hasAmount: boolean;
  isDamage: boolean; isHeal: boolean;
  zone: string;
  zoneId: number;          // ZONE_CHANGE: the instance (map) id; 0 and 1 are the continents
  map: MapBounds | null;
  advancedEnabled: boolean | null;
  unconscious: boolean;    // feign death, not a real death
}

export class BadLineError extends Error {
  constructor(reason: string) { super(`bad log line: ${reason}`); this.name = "BadLineError"; }
}

const ADV_LEN = 19;
const NO_UNIT: Unit = { guid: "", name: "", flags: 0, raidFlags: 0 };

export function parseLine(rawLine: string): LogEvent {
  const line = rawLine.replace(/[\r\n]+$/, "");
  const i = line.indexOf("  ");
  if (i < 0) throw new BadLineError("no timestamp separator");
  const time = parseTime(line.slice(0, i));
  const f = splitCsv(line.slice(i + 2));
  if (f.length === 0 || f[0] === "") throw new BadLineError("empty record");
  const type = f[0] as string;
  const ev: LogEvent = {
    time, type, src: NO_UNIT, dst: NO_UNIT, info: null, amount: 0, hasAmount: false,
    isDamage: false, isHeal: false, zone: "", zoneId: 0, map: null, advancedEnabled: null, unconscious: false,
  };
  switch (type) {
    case "COMBAT_LOG_VERSION":
      for (let k = 1; k + 1 < f.length; k++) if (f[k] === "ADVANCED_LOG_ENABLED") ev.advancedEnabled = f[k + 1] === "1";
      break;
    case "ZONE_CHANGE":
      if (f.length > 2) ev.zone = f[2] ?? "";
      if (f.length > 1) ev.zoneId = Number.parseInt(f[1] ?? "", 10) || 0;
      break;
    case "MAP_CHANGE":
      ev.map = parseMapChange(f);
      break;
    default:
      parseCombat(ev, f);
  }
  return ev;
}

/** Cheap check used while catching up on an old log: is this a zone/map context line? */
export const isContextLine = (line: string): boolean => line.includes("  MAP_CHANGE,") || line.includes("  ZONE_CHANGE,");

/** Parse only the timestamp of a line (null when malformed). Used to decide when catch-up ends. */
export function lineTime(line: string): number | null {
  const i = line.indexOf("  ");
  if (i < 0) return null;
  try { return parseTime(line.slice(0, i)); } catch { return null; }
}

function num(s: string | undefined): number { return s === undefined || s.trim() === "" ? NaN : Number(s); }
function int(s: string | undefined): number { return s !== undefined && /^[+-]?\d+$/.test(s) ? Number(s) : NaN; }

function parseMapChange(f: string[]): MapBounds | null {
  if (f.length < 7) return null;
  const id = int(f[1]);
  const a = num(f[3]), b = num(f[4]), c = num(f[5]), d = num(f[6]);
  if ([id, a, b, c, d].some(Number.isNaN)) return null;
  return { id, name: f[2] ?? "", x0: Math.min(a, b), x1: Math.max(a, b), y0: Math.min(c, d), y1: Math.max(c, d) };
}

function parseCombat(ev: LogEvent, f: string[]): void {
  if (f.length < 9) return;
  ev.src = unitAt(f, 1);
  ev.dst = unitAt(f, 5);
  if (ev.type === "UNIT_DIED" && f.length > 9 && f[9] === "1") ev.unconscious = true;
  const prefix = prefixLen(ev.type);
  let start = 9 + Math.max(prefix, 0);
  ev.info = prefix >= 0 ? parseInfo(f, start) : scanInfo(f);
  ev.isDamage = isDamage(ev.type);
  ev.isHeal = ev.type === "SPELL_HEAL" || ev.type === "SPELL_PERIODIC_HEAL";
  if (prefix >= 0 && (ev.isDamage || ev.isHeal)) {
    if (ev.info) start += ADV_LEN;
    const v = num(f[start]);
    if (start < f.length && !Number.isNaN(v)) { ev.amount = v; ev.hasAmount = true; }
  }
}

function scanInfo(f: string[]): Info | null {
  for (let k = 9; k + ADV_LEN <= f.length; k++) {
    const info = parseInfo(f, k);
    if (info?.hasPos) return info;
  }
  return null;
}

function isDamage(t: string): boolean {
  if (t === "DAMAGE_SHIELD" || t === "DAMAGE_SPLIT") return true;
  return t.endsWith("_DAMAGE") && !t.endsWith("_LANDED");
}

function prefixLen(t: string): number {
  if (t.startsWith("SWING_")) return 0;
  if (t.startsWith("ENVIRONMENTAL_")) return 1;
  if (t.startsWith("SPELL_") || t.startsWith("RANGE_") || t === "DAMAGE_SHIELD" || t === "DAMAGE_SPLIT" || t === "DAMAGE_SHIELD_MISSED") return 3;
  return -1;
}

const isEmptyGuid = (g: string): boolean => g === "" || g === "0000000000000000" || g === "nil";

function parseHex(s: string | undefined): number {
  const t = (s ?? "").replace(/^0[xX]/, "");
  if (!/^[0-9a-fA-F]{1,8}$/.test(t)) return 0;
  return parseInt(t, 16) >>> 0;
}

function unitAt(f: string[], i: number): Unit {
  let guid = f[i] ?? "";
  let name = f[i + 1] ?? "";
  if (isEmptyGuid(guid)) guid = "";
  if (name === "nil") name = "";
  return { guid, name, flags: parseHex(f[i + 2]), raidFlags: parseHex(f[i + 3]) };
}

function parseInfo(f: string[], s: number): Info | null {
  const guid = f[s];
  if (guid === undefined || s + ADV_LEN > f.length || kindOf(guid) === "other") return null;
  const owner = f[s + 1] ?? "";
  const info: Info = {
    guid, owner: isEmptyGuid(owner) ? "" : owner, hp: 0, maxHp: 0, hasHp: false,
    x: 0, y: 0, mapId: 0, facing: 0, level: 0, hasPos: false,
  };
  const hp = num(f[s + 2]), mx = num(f[s + 3]);
  if (!Number.isNaN(hp) && !Number.isNaN(mx)) { info.hp = hp; info.maxHp = mx; info.hasHp = true; }
  const x = num(f[s + 14]), y = num(f[s + 15]), mp = int(f[s + 16]);
  if (Number.isFinite(x) && Number.isFinite(y) && !Number.isNaN(mp)) { info.x = x; info.y = y; info.mapId = mp; info.hasPos = true; }
  const facing = num(f[s + 17]); info.facing = Number.isNaN(facing) ? 0 : facing;
  const lvl = int(f[s + 18]); info.level = Number.isNaN(lvl) ? 0 : lvl;
  return info;
}

/** Parses "M/D/YYYY HH:MM:SS.mmm[+-H[:MM]]" to epoch ms. Without an offset the machine's local zone applies. */
export function parseTime(s: string): number {
  const bad = (): never => { throw new BadLineError(`timestamp ${JSON.stringify(s)}`); };
  const sp = s.indexOf(" ");
  if (sp < 0) return bad();
  const date = s.slice(0, sp).split("/");
  if (date.length !== 3) return bad();
  const split = splitOffset(s.slice(sp + 1));
  if (!split) return bad();
  const [secsPart, frac = ""] = split.rest.split(".", 2) as [string, string?];
  const hms = secsPart.split(":");
  if (hms.length !== 3) return bad();
  const nums = [...date, ...hms].map((p) => (/^\d+$/.test(p) ? Number(p) : NaN));
  const [mo, d, y, hh, mm, ss] = nums as [number, number, number, number, number, number];
  const hi = [12, 31, y, 23, 59, 60];
  const lo = [1, 1, y, 0, 0, 0];
  if (nums.some((n, i) => Number.isNaN(n) || n < (lo[i] as number) || n > (hi[i] as number))) return bad();
  if (frac !== "" && !/^\d+$/.test(frac)) return bad();
  const ms = frac === "" ? 0 : Math.floor(Number(frac.slice(0, 9).padEnd(9, "0")) / 1e6);
  if (split.hasOffset) return Date.UTC(y, mo - 1, d, hh, mm, ss, ms) - split.off * 1000;
  return new Date(y, mo - 1, d, hh, mm, ss, ms).getTime();
}

function splitOffset(clock: string): { rest: string; off: number; hasOffset: boolean } | null {
  const k = Math.max(clock.lastIndexOf("+"), clock.lastIndexOf("-"));
  if (k <= 0) return { rest: clock, off: 0, hasOffset: false };
  const o = clock.slice(k);
  const sign = o[0] === "-" ? -1 : 1;
  const [hs = "", ms] = o.slice(1).split(":", 2) as [string, string?];
  if (!/^\d+$/.test(hs) || (ms !== undefined && !/^\d+$/.test(ms))) return null;
  return { rest: clock.slice(0, k), off: sign * (Number(hs) * 3600 + Number(ms ?? 0) * 60), hasOffset: true };
}

/** Split on commas honouring double quotes ("" escapes a quote). */
export function splitCsv(s: string): string[] {
  const out: string[] = [];
  let pos = 0;
  for (;;) {
    if (s[pos] === '"') {
      let b = "";
      let p = pos + 1;
      let closed = false;
      for (; p < s.length; p++) {
        const c = s[p] as string;
        if (c !== '"') { b += c; continue; }
        if (s[p + 1] === '"') { b += '"'; p++; continue; }
        closed = true; p++; break;
      }
      if (!closed) throw new BadLineError("unterminated quote");
      out.push(b);
      if (p >= s.length) return out;
      if (s[p] !== ",") throw new BadLineError("garbage after quote");
      pos = p + 1;
      continue;
    }
    const next = s.indexOf(",", pos);
    if (next < 0) { out.push(s.slice(pos)); return out; }
    out.push(s.slice(pos, next));
    pos = next + 1;
  }
}
