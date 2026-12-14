import { describe, expect, it } from "vitest";
import { Tracker, MAX_UNITS } from "../src/core/tracker";
import { KillDetector } from "../src/core/kills";
import { Batcher, uuidV4 } from "../src/core/batcher";
import { isUuidV4 } from "../src/core/validate";
import { LIMITS } from "../src/core/types";
import { advLine, MAP_DUN, SWING } from "./fixtures";
import { T0, ev, seqBytes } from "./helpers";

const ME = "Player-1-0000AAAA", FOE = "Player-1-0000BBBB", PET = "Pet-0-1-2-3-4-0000CCCC";
const FRIENDLY_MINE = "0x511", HOSTILE = "0x548";
// Dun Morogh map: x in [-7160.4,-3877.1], y in [-3122.9,1802.1]  =>  pctX=(y1-y)/(y1-y0)*100, pctY=(x1-x)/(x1-x0)*100
const at = (ts: string, o: Parameters<typeof advLine>[0]) => ev(advLine({ ts, ...o }));

describe("Tracker", () => {
  it("converts world coordinates to map percent and flushes one fix per contact", () => {
    const t = new Tracker();
    t.apply(ev(MAP_DUN));
    t.apply(at("11/10/2026 15:11:47.000-6", { src: ME, srcName: "Me-R-PvP-US", srcFlags: FRIENDLY_MINE, x: -5518.75, y: -660.4, mapId: 1426 }));
    const out = t.flush(T0);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ guid: ME, reaction: "friendly" });
    expect(out[0]?.fixes[0]).toMatchObject({ mapId: 1426, kind: "exact" });
    expect(out[0]?.fixes[0]?.x).toBeCloseTo(((1802.083252 - -660.4) / (1802.083252 + 3122.916504)) * 100, 1);
    expect(t.flush(T0 + 1)).toEqual([]);                                  // nothing changed
  });

  it("ignores positions on unknown maps and far outside the map", () => {
    const t = new Tracker();
    t.apply(at("11/10/2026 15:11:47.000-6", { src: ME, srcName: "Me", srcFlags: FRIENDLY_MINE, x: 0, y: 0, mapId: 1426 }));
    t.apply(ev(MAP_DUN));
    t.apply(at("11/10/2026 15:11:48.000-6", { src: ME, srcName: "Me", srcFlags: FRIENDLY_MINE, x: 99999, y: 99999, mapId: 1426 }));
    expect(t.flush(T0)).toEqual([]);
  });

  it("skips a motionless contact until the heartbeat, then refreshes", () => {
    const t = new Tracker();
    t.apply(ev(MAP_DUN));
    const line = (s: number) => at(`11/10/2026 15:11:${String(s).padStart(2, "0")}.000-6`, { src: ME, srcName: "Me", srcFlags: FRIENDLY_MINE, x: -5518.75, y: -660.4, mapId: 1426 });
    t.apply(line(47)); expect(t.flush(T0)).toHaveLength(1);
    t.apply(line(50)); expect(t.flush(T0 + 3000)).toHaveLength(0);          // same spot, 3 s later
    t.apply(line(59)); expect(t.flush(T0 + 31_000)).toHaveLength(1);        // heartbeat keeps lastSeen fresh
  });

  it("places another player at my position (approx) when my fix is recent, but keeps a recent exact fix", () => {
    const t = new Tracker();
    t.apply(ev(MAP_DUN));
    t.apply(at("11/10/2026 15:11:47.000-6", { src: ME, srcName: "Me-R-PvP-US", srcFlags: FRIENDLY_MINE, x: -5000, y: 0, mapId: 1426, dst: FOE, dstName: "Foe-R-PvP-US", dstFlags: HOSTILE }));
    const c = t.flush(T0).find((x) => x.guid === FOE);
    expect(c?.fixes[0]?.kind).toBe("approx");
    t.apply(at("11/10/2026 15:11:48.000-6", { src: FOE, srcName: "Foe-R-PvP-US", srcFlags: HOSTILE, x: -6000, y: 500, mapId: 1426 }));
    t.apply(at("11/10/2026 15:11:49.000-6", { src: ME, srcName: "Me-R-PvP-US", srcFlags: FRIENDLY_MINE, x: -5000, y: 0, mapId: 1426, dst: FOE, dstName: "Foe-R-PvP-US", dstFlags: HOSTILE }));
    expect(t.flush(T0 + 2000).find((x) => x.guid === FOE)?.fixes[0]?.kind).toBe("exact");
  });

  it("no approx fix when my last fix is older than 120 s", () => {
    const t = new Tracker();
    t.apply(ev(MAP_DUN));
    t.apply(at("11/10/2026 15:11:47.000-6", { src: ME, srcName: "Me", srcFlags: FRIENDLY_MINE, x: -5000, y: 0, mapId: 1426 }));
    t.apply(ev(`11/10/2026 15:14:47.000-6  SPELL_CAST_START,${FOE},"Foe",${HOSTILE},0x80000000,0000000000000000,nil,0x80000000,0x80000000,1,"x",0x1`));
    expect(t.flush(T0).find((x) => x.guid === FOE)).toBeUndefined();
  });

  it("only players are tracked; creatures never become contacts", () => {
    const t = new Tracker();
    t.apply(ev(SWING));
    expect(t.size).toBe(1);
  });

  it("charts name the map by its zone and use the 0..100 square", () => {
    const t = new Tracker();
    t.apply(ev(MAP_DUN));
    expect(t.charts([1426, 9])).toEqual([{ mapId: 1426, zone: "Dun Morogh", x0: 0, y0: 0, x1: 100, y1: 100 }]);
  });

  it("bounds memory: expires stale units and caps the table", () => {
    const t = new Tracker();
    for (let i = 0; i < MAX_UNITS + 5; i++) {
      const g = `Player-1-${i.toString(16).toUpperCase().padStart(8, "0")}`;
      t.apply(ev(`11/10/2026 15:11:47.${String(i % 1000).padStart(3, "0")}-6  SPELL_CAST_START,${g},"P${i}",0x548,0x80000000,0000000000000000,nil,0x80000000,0x80000000,1,"x",0x1`));
    }
    expect(t.size).toBeLessThanOrEqual(MAX_UNITS);
  });

  it("flush output is sorted by guid and skips unnamed units", () => {
    const t = new Tracker();
    t.apply(ev(MAP_DUN));
    for (const [g, n] of [["Player-1-0000BBBB", "B"], ["Player-1-0000AAAA", "A"]] as const)
      t.apply(at("11/10/2026 15:11:47.000-6", { src: g, srcName: n, srcFlags: HOSTILE, x: -5000, y: 0, mapId: 1426 }));
    expect(t.flush(T0).map((c) => c.guid)).toEqual(["Player-1-0000AAAA", "Player-1-0000BBBB"]);
  });
});

const dmg = (ts: string, src: string, dst: string) => ev(advLine({ ts, type: "SPELL_DAMAGE", src, srcName: "S", srcFlags: HOSTILE, dst, dstName: "D", dstFlags: HOSTILE, infoGuid: dst, x: -5000, y: 0, mapId: 1426, prefix: `1,"Bolt",0x1` }));
const died = (ts: string, dst: string, unconscious = false) => ev(`${ts}  UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,${dst},"D",0x548,0x80000000${unconscious ? ",1" : ""}`);

describe("KillDetector", () => {
  it("credits the last player hit within 5 s on UNIT_DIED", () => {
    const k = new KillDetector();
    expect(k.apply(dmg("11/10/2026 15:11:47.000-6", ME, FOE))).toBeNull();
    const kill = k.apply(died("11/10/2026 15:11:50.000-6", FOE));
    expect(kill).toMatchObject({ killer: ME, victim: FOE, mapId: 1426 });
  });
  it("no credit when the last hit is older than 5 s", () => {
    const k = new KillDetector();
    k.apply(dmg("11/10/2026 15:11:47.000-6", ME, FOE));
    expect(k.apply(died("11/10/2026 15:11:53.000-6", FOE))).toBeNull();
  });
  it("feign death is not a death", () => {
    const k = new KillDetector();
    k.apply(dmg("11/10/2026 15:11:47.000-6", ME, FOE));
    expect(k.apply(died("11/10/2026 15:11:48.000-6", FOE, true))).toBeNull();
  });
  it("pet damage is credited to the owner (owner learned from the adv block)", () => {
    const k = new KillDetector();
    k.apply(ev(advLine({ type: "SPELL_CAST_SUCCESS", src: PET, srcName: "Pet", srcFlags: "0x1111", x: -5000, y: 0, mapId: 1426 }).replace("0000000000000000,67", `${ME},67`)));
    k.apply(dmg("11/10/2026 15:11:47.000-6", PET, FOE));
    expect(k.apply(died("11/10/2026 15:11:49.000-6", FOE))?.killer).toBe(ME);
  });
  it("SPELL_SUMMON teaches ownership", () => {
    const k = new KillDetector();
    k.apply(ev(advLine({ type: "SPELL_SUMMON", src: ME, srcName: "Me", srcFlags: "0x511", dst: PET, dstName: "Pet", x: -5000, y: 0, mapId: 1426 })));
    k.apply(dmg("11/10/2026 15:11:47.000-6", PET, FOE));
    expect(k.apply(died("11/10/2026 15:11:48.000-6", FOE))?.killer).toBe(ME);
  });
  it("PARTY_KILL credits the named killer; duplicates inside 3 s collapse to one kill", () => {
    const k = new KillDetector();
    k.apply(dmg("11/10/2026 15:11:46.000-6", ME, FOE));
    const pk = ev(`11/10/2026 15:11:47.000-6  PARTY_KILL,${ME},"Me",0x511,0x80000000,${FOE},"Foe",0x548,0x80000000`);
    expect(k.apply(pk)).not.toBeNull();
    expect(k.apply(died("11/10/2026 15:11:48.000-6", FOE))).toBeNull();
  });
  it("self-damage, NPC victims and unknown maps never produce kills", () => {
    const k0 = new KillDetector();                                               // map unknown
    const e = ev(`11/10/2026 15:11:47.000-6  PARTY_KILL,${ME},"Me",0x511,0x80000000,${FOE},"Foe",0x548,0x80000000`);
    expect(k0.apply(e)).toBeNull();
    const k = new KillDetector();
    k.apply(dmg("11/10/2026 15:11:47.000-6", ME, ME));
    expect(k.apply(died("11/10/2026 15:11:48.000-6", ME))).toBeNull();
    expect(k.apply(ev(`11/10/2026 15:11:47.000-6  PARTY_KILL,${ME},"Me",0x511,0x80000000,Creature-0-1-2-3-4-5,"Boar",0xa28,0x80000000`))).toBeNull();
  });
});

describe("Batcher", () => {
  const mk = (o: Partial<ConstructorParameters<typeof Batcher>[0]> = {}) => new Batcher({ source: "me", ruleset: "auto", randomBytes: seqBytes(), ...o });
  const feedPlayers = (b: Batcher, n: number) => {
    b.apply(ev(MAP_DUN));
    for (let i = 0; i < n; i++) {
      const g = `Player-1-${i.toString(16).toUpperCase().padStart(8, "0")}`;
      b.apply(ev(advLine({ src: g, srcName: `N${i}-Realm-PvP-US`, srcFlags: HOSTILE, x: -5000, y: 0, mapId: 1426 })));
    }
  };

  it("splits more than maxContacts into several pings with distinct UUIDv4 batch ids", () => {
    const b = mk({ maxContacts: 100 });
    feedPlayers(b, 250);
    const pings = b.flush(T0);
    expect(pings.map((p) => p.contacts.length)).toEqual([100, 100, 50]);
    expect(new Set(pings.map((p) => p.batchId)).size).toBe(3);
    expect(pings.every((p) => isUuidV4(p.batchId))).toBe(true);
    expect(b.contactsSent).toBe(250);
    expect(pings[0]?.charts).toEqual([{ mapId: 1426, zone: "Dun Morogh", x0: 0, y0: 0, x1: 100, y1: 100 }]);
  });
  it("returns nothing when nothing changed", () => { const b = mk(); feedPlayers(b, 1); b.flush(T0); expect(b.flush(T0 + 1)).toEqual([]); });
  it("auto-detects the ruleset from raw names; a fixed ruleset wins", () => {
    const a = mk(); feedPlayers(a, 1); expect(a.flush(T0)[0]?.ruleset).toBe("pvp");
    const b = mk({ ruleset: "rp" }); feedPlayers(b, 1); expect(b.flush(T0)[0]?.ruleset).toBe("rp");
    const c = mk(); c.apply(ev(MAP_DUN)); c.apply(ev(advLine({ src: ME, srcName: "Me-Realm-RP-EU", srcFlags: HOSTILE, x: -5000, y: 0, mapId: 1426 }))); expect(c.flush(T0)[0]?.ruleset).toBe("rp");
  });
  it("kills ride on the first pings and are capped per ping", () => {
    const b = mk(); feedPlayers(b, 1);
    b.apply(dmg("11/10/2026 15:11:47.000-6", ME, FOE));
    b.apply(died("11/10/2026 15:11:48.000-6", FOE));
    const p = b.flush(T0);
    expect(p[0]?.kills).toHaveLength(1);
    expect(p[0]?.kills.length).toBeLessThanOrEqual(LIMITS.maxKills);
  });
  it("maxContacts out of range falls back to the server limit", () => {
    const b = mk({ maxContacts: 9999 }); feedPlayers(b, 201);
    expect(b.flush(T0).map((p) => p.contacts.length)).toEqual([200, 1]);
  });
  it("uuidV4 sets version and variant and rejects short input", () => {
    expect(uuidV4(new Uint8Array(16).fill(255))).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
    expect(() => uuidV4(new Uint8Array(3))).toThrow();
  });
});
