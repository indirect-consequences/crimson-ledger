import { describe, expect, it } from "vitest";
import { ValidationError, isUuidV4, parseGuid, validatePing } from "../src/core/validate";
import type { Ping } from "../src/core/types";
import { T0 } from "./helpers";

const good = (): Ping => ({
  batchId: "123e4567-e89b-42d3-a456-426614174000", source: "my-pc", ruleset: "pvp", sentAt: T0,
  contacts: [{ guid: "Player-1-0000AAAA", name: "Ann", raw: "Ann-R-PvP-US", reaction: "hostile", lastSeen: T0, fixes: [{ t: T0, mapId: 1426, x: 50, y: 50, kind: "exact" }] }],
  charts: [{ mapId: 1426, zone: "Dun Morogh", x0: 0, y0: 0, x1: 100, y1: 100 }],
  kills: [{ t: T0, killer: "Player-1-0000AAAA", victim: "Player-1-0000BBBB", mapId: 1426 }],
});
const path = (mut: (p: Ping) => void): string | undefined => {
  const p = good(); mut(p);
  try { validatePing(p, T0); } catch (e) { if (e instanceof ValidationError) return e.path; throw e; }
  return undefined;
};

describe("validatePing", () => {
  it("accepts a good ping", () => { expect(path(() => undefined)).toBeUndefined(); });
  it.each<[string, (p: Ping) => void, string]>([
    ["bad batch id", (p) => { p.batchId = "nope"; }, "batchId"],
    ["bad source", (p) => { p.source = "has space"; }, "source"],
    ["bad ruleset", (p) => { p.ruleset = "x" as never; }, "ruleset"],
    ["clock skew", (p) => { p.sentAt = T0 - 11 * 60_000; }, "sentAt"],
    ["malformed guid", (p) => { (p.contacts[0] as { guid: string }).guid = "Player-1-zz"; }, "contacts[0].guid"],
    ["duplicate guid", (p) => { p.contacts.push({ ...(p.contacts[0] as Ping["contacts"][0]) }); }, "contacts[1].guid"],
    ["empty name", (p) => { (p.contacts[0] as { name: string }).name = ""; }, "contacts[0].name"],
    ["zero-width char in name", (p) => { (p.contacts[0] as { name: string }).name = "A​B"; }, "contacts[0].name"],
    ["name too long", (p) => { (p.contacts[0] as { name: string }).name = "x".repeat(25); }, "contacts[0].name"],
    ["bad reaction", (p) => { (p.contacts[0] as { reaction: string }).reaction = "x"; }, "contacts[0].reaction"],
    ["stale lastSeen", (p) => { (p.contacts[0] as { lastSeen: number }).lastSeen = T0 - 25 * 3600_000; }, "contacts[0].lastSeen"],
    ["future fix", (p) => { (p.contacts[0]?.fixes[0] as { t: number }).t = T0 + 6 * 60_000; }, "contacts[0].fixes[0].t"],
    ["coord out of range", (p) => { (p.contacts[0]?.fixes[0] as { x: number }).x = 100.5; }, "contacts[0].fixes[0].x"],
    ["NaN coord", (p) => { (p.contacts[0]?.fixes[0] as { y: number }).y = NaN; }, "contacts[0].fixes[0].y"],
    ["map id zero", (p) => { (p.contacts[0]?.fixes[0] as { mapId: number }).mapId = 0; }, "contacts[0].fixes[0].mapId"],
    ["bad kind", (p) => { (p.contacts[0]?.fixes[0] as { kind: string }).kind = "x"; }, "contacts[0].fixes[0].kind"],
    ["empty zone", (p) => { (p.charts[0] as { zone: string }).zone = ""; }, "charts[0].zone"],
    ["chart coord", (p) => { (p.charts[0] as { x1: number }).x1 = 101; }, "charts[0].x1"],
    ["self kill", (p) => { (p.kills[0] as { victim: string }).victim = "Player-1-0000AAAA"; }, "kills[0].victim"],
    ["bad killer", (p) => { (p.kills[0] as { killer: string }).killer = "x"; }, "kills[0].killer"],
    ["too many contacts", (p) => { p.contacts = Array.from({ length: 201 }, () => p.contacts[0] as never); }, "contacts"],
    ["too many charts", (p) => { p.charts = Array.from({ length: 51 }, () => p.charts[0] as never); }, "charts"],
    ["too many kills", (p) => { p.kills = Array.from({ length: 201 }, () => p.kills[0] as never); }, "kills"],
    ["too many fixes", (p) => { (p.contacts[0] as { fixes: unknown[] }).fixes = Array.from({ length: 51 }, () => p.contacts[0]?.fixes[0]); }, "contacts[0].fixes"],
  ])("rejects %s with the exact path", (_n, mut, want) => { expect(path(mut)).toBe(want); });

  it("empty raw is allowed", () => { expect(path((p) => { (p.contacts[0] as { raw: string }).raw = ""; })).toBeUndefined(); });
  it("guid and uuid helpers", () => {
    expect(parseGuid("Creature-0-6835-0-11-1397-0001738601")).toBeNull();            // the server only accepts hex tails
    expect(parseGuid("Player-1-0000AAAA")).toBe("Player");
    expect(parseGuid("P".repeat(70))).toBeNull();
    expect(isUuidV4("123e4567-e89b-12d3-a456-426614174000")).toBe(false);
  });
});
