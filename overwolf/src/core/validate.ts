import { FIX_KINDS, LIMITS, REACTIONS, RULESETS, runeCount, type Chart, type Contact, type Fix, type Kill, type Ping } from "./types";

const GUID_RE = /^(Player|Creature|Pet|Vehicle)-\d+-[0-9A-F]{4,16}$/;
const UUID_V4_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;
const SOURCE_RE = /^[A-Za-z0-9_.-]{1,32}$/;
// Control (Cc) and format (Cf: zero-width, bidi overrides) characters.
export const LAYER_RE = /^\d{1,10}-\d{1,10}$/;
const BAD_CHARS_RE = /[\p{Cc}\p{Cf}]/u;

export class ValidationError extends Error {
  constructor(public readonly path: string, public readonly reason: string) {
    super(`${path} ${reason}`);
    this.name = "ValidationError";
  }
}

export function parseGuid(s: string): string | null {
  if (s.length > 64 || !GUID_RE.test(s)) return null;
  return s.slice(0, s.indexOf("-"));
}
export const isUuidV4 = (s: string): boolean => s.length === 36 && UUID_V4_RE.test(s);

const fail = (path: string, reason: string): never => { throw new ValidationError(path, reason); };

function under<T>(prefix: string, fn: () => T): T {
  try { return fn(); } catch (e) {
    if (e instanceof ValidationError) {
      throw new ValidationError(e.path === "" || e.path.startsWith("[") ? prefix + e.path : `${prefix}.${e.path}`, e.reason);
    }
    throw e;
  }
}

/** Single gate before a ping is queued. Throws ValidationError naming the JSON path of the first failure. */
export function validatePing(p: Ping, nowMs: number): void {
  if (!isUuidV4(p.batchId)) fail("batchId", "must be a UUIDv4");
  if (p.source.length > LIMITS.maxSourceLen || !SOURCE_RE.test(p.source)) fail("source", "must match [A-Za-z0-9_.-]{1,32}");
  if (!RULESETS.includes(p.ruleset)) fail("ruleset", "unknown ruleset");
  const skew = nowMs - p.sentAt;
  if (Math.abs(skew) > LIMITS.maxClockSkewMs) fail("sentAt", "clock skew too large");
  checkLayer("layer", p.layer);
  if (p.contacts.length > LIMITS.maxContacts) fail("contacts", "too many (max 200)");
  const seen = new Set<string>();
  p.contacts.forEach((c, i) => under(`contacts[${i}]`, () => validateContact(c, nowMs, seen)));
  if (p.charts.length > LIMITS.maxCharts) fail("charts", "too many (max 50)");
  p.charts.forEach((c, i) => under(`charts[${i}]`, () => validateChart(c)));
  if (p.kills.length > LIMITS.maxKills) fail("kills", "too many (max 200)");
  p.kills.forEach((k, i) => under(`kills[${i}]`, () => validateKill(k, nowMs)));
}

function validateContact(c: Contact, now: number, seen: Set<string>): void {
  if (!parseGuid(c.guid)) fail("guid", "malformed GUID");
  if (seen.has(c.guid)) fail("guid", "duplicate in ping");
  seen.add(c.guid);
  validateText("name", c.name, LIMITS.maxNameRunes, false);
  validateText("raw", c.raw, LIMITS.maxRawRunes, true);
  if (!REACTIONS.includes(c.reaction)) fail("reaction", "unknown reaction");
  validateTime("lastSeen", c.lastSeen, now);
  if (c.fixes.length > LIMITS.maxFixesPerContact) fail("fixes", "too many (max 50)");
  c.fixes.forEach((f, j) => under(`fixes[${j}]`, () => validateFix(f, now)));
}

function validateFix(f: Fix, now: number): void {
  validateTime("t", f.t, now);
  if (!(f.mapId > 0)) fail("mapId", "must be positive");
  validateCoord("x", f.x);
  validateCoord("y", f.y);
  if (!FIX_KINDS.includes(f.kind)) fail("kind", "unknown kind");
  checkLayer("layer", f.layer);
}

function validateChart(c: Chart): void {
  if (!(c.mapId > 0)) fail("mapId", "must be positive");
  validateText("zone", c.zone, LIMITS.maxZoneRunes, false);
  validateCoord("x0", c.x0); validateCoord("y0", c.y0); validateCoord("x1", c.x1); validateCoord("y1", c.y1);
}

function validateKill(k: Kill, now: number): void {
  validateTime("t", k.t, now);
  if (!parseGuid(k.killer)) fail("killer", "malformed GUID");
  if (!parseGuid(k.victim)) fail("victim", "malformed GUID");
  if (k.killer === k.victim) fail("victim", "must differ from killer");
  if (!(k.mapId > 0)) fail("mapId", "must be positive");
  checkLayer("layer", k.layer);
}

function checkLayer(path: string, v: string | undefined): void {
  if (v !== undefined && !LAYER_RE.test(v)) fail(path, "must look like <serverId>-<zoneUid>");
}

function validateTime(path: string, t: number, now: number): void {
  if (!Number.isFinite(t) || t < now - LIMITS.maxFixAgeMs || t > now + LIMITS.maxFixFutureMs) fail(path, "outside [now-24h, now+5m]");
}

function validateCoord(path: string, v: number): void {
  if (!Number.isFinite(v) || v < 0 || v > LIMITS.maxCoord) fail(path, "out of range [0,100]");
}

function validateText(path: string, s: string, maxRunes: number, allowEmpty: boolean): void {
  if (s === "") { if (allowEmpty) return; fail(path, "must not be empty"); }
  if (runeCount(s) > maxRunes) fail(path, "too long");
  if (BAD_CHARS_RE.test(s)) fail(path, "contains control or format characters");
}
