import { describe, expect, it } from "vitest";
import { LAYER_LIFETIME_MS, LayerDetector } from "../src/core/layers";
import { parseLine } from "../src/core/parser";
import { Batcher } from "../src/core/batcher";

const ts = (sec: number): string => {
  const h = 10 + Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const p = (n: number): string => String(n).padStart(2, "0");
  return `11/10/2026 ${p(h)}:${p(m)}:${p(s)}.000-6`;
};
const creature = (zone: number): string => `Creature-0-6835-0-${zone}-1397-0001738601`;
// A creature hits me (the log owner: flags 0x511 has the "mine" bit).
const hit = (sec: number, zone: number) =>
  parseLine(`${ts(sec)}  SPELL_DAMAGE,${creature(zone)},"Seer",0xa48,0x80000000,Player-1-0000AAAA,"Alpha-Realm-PvP-US",0x511,0x80000000,9532,"Bolt",0x8`);
const zone = (sec: number, name: string) => parseLine(`${ts(sec)}  ZONE_CHANGE,0,"${name}",0`);
const noise = (sec: number) => parseLine(`${ts(sec)}  SPELL_CAST_SUCCESS,Player-1-0000BBBB,"Beta-Realm-PvP-US",0x511,0x80000000,0000000000000000,nil,0x80000000,0x80000000,1,"Bolt",0x1`);

function detected(): LayerDetector {
  const d = new LayerDetector();
  d.apply(zone(0, "Elwynn Forest"));
  d.apply(hit(1, 11));
  expect(d.apply(hit(2, 11))).toBe("6835-11");
  return d;
}

describe("layer lifetime", () => {
  it("a different zone forgets the layer; the same zone repeated does not; the first ZONE_CHANGE only records", () => {
    const d = detected();
    d.apply(zone(10, "Elwynn Forest"));
    expect(d.layer).toBe("6835-11");
    d.apply(zone(20, "Westfall"));
    expect(d.layer).toBe("");
    d.apply(hit(21, 12));
    expect(d.apply(hit(22, 12))).toBe("6835-12");
    const first = new LayerDetector();
    first.apply(hit(1, 11)); first.apply(hit(2, 11)); first.apply(zone(3, "Elwynn Forest"));
    expect(first.layer).toBe("6835-11");
  });
  it("expires after 30 minutes on the log clock; one sighting of the same key restores it and restarts the time", () => {
    const d = detected();                       // confirmed at +2 s
    d.apply(noise(2 + LAYER_LIFETIME_MS / 1000));
    expect(d.layer).toBe("6835-11");            // exactly at the limit
    d.apply(noise(3 + LAYER_LIFETIME_MS / 1000));
    expect(d.layer).toBe("");
    d.apply(hit(7200, 11));
    expect(d.layer).toBe("");                   // an expired layer is not trusted: one sighting is not enough
    d.apply(hit(7201, 11));
    expect(d.layer).toBe("6835-11");
    d.apply(noise(7201 + LAYER_LIFETIME_MS / 1000));
    expect(d.layer).toBe("6835-11");
    d.apply(hit(7201 + 20 * 60, 11));           // seen again inside the lifetime: the 30 minutes restart
    d.apply(noise(7201 + 20 * 60 + LAYER_LIFETIME_MS / 1000));
    expect(d.layer).toBe("6835-11");
    d.apply(hit(1, 11));                        // an old replayed line does not shorten it
    expect(d.layer).toBe("6835-11");
  });
  it("a layer confirmed right after a zone change is accepted", () => {
    const d = detected();
    d.apply(zone(10, "Westfall")); d.apply(hit(11, 12));
    expect(d.apply(hit(14, 12))).toBe("6835-12");
  });
  it("after expiry a different key needs two sightings; the clock never moves backwards", () => {
    const d = detected();
    d.apply(hit(7200, 12));
    expect(d.layer).toBe("");
    d.apply(hit(7201, 12));
    expect(d.layer).toBe("6835-12");
    const e = detected();
    e.apply(noise(3600)); e.apply(noise(0));
    expect(e.layer).toBe("");
  });
});

describe("batcher posts the layer only while it holds", () => {
  const mk = (): Batcher => new Batcher({ ruleset: "pvp", randomBytes: (n: number) => new Uint8Array(n).fill(7), installId: "i" } as never);
  const seen = (b: Batcher, sec: number, guid: string, name: string): void => b.apply(parseLine(
    `${ts(sec)}  SPELL_CAST_SUCCESS,${guid},"${name}-Realm-PvP-US",0x548,0x80000000,0000000000000000,nil,0x80000000,0x80000000,1,"Bolt",0x1,${guid},0000000000000000,67,67,20,0,47,0,0,0,0,184,184,0,-8812.84,652.15,1453,0.69,60`));
  it("stamps, then drops the stamp after a zone change, then after 30 minutes", () => {
    const b = mk();
    b.apply(parseLine(`${ts(0)}  MAP_CHANGE,1453,"Stormwind City",-7995.83,-9154.17,1722.92,-14.58`));
    b.apply(zone(0, "Stormwind City"));
    b.apply(hit(1, 11)); b.apply(hit(2, 11));
    seen(b, 3, "Player-1-0000BBBB", "Bee");
    const a = b.flush(Date.now());
    expect(a[0]?.layer).toBe("6835-11");
    expect(a[0]?.contacts[0]?.fixes[0]?.layer).toBe("6835-11");
    b.apply(zone(10, "Elwynn Forest"));
    seen(b, 11, "Player-1-0000CCCC", "Cee");
    expect(b.flush(Date.now())[0]?.layer).toBeUndefined();
  });
  it("posts without a layer once 30 minutes passed since the layer was last seen", () => {
    const b = mk();
    b.apply(parseLine(`${ts(0)}  MAP_CHANGE,1453,"Stormwind City",-7995.83,-9154.17,1722.92,-14.58`));
    b.apply(hit(1, 11)); b.apply(hit(2, 11));
    seen(b, 3, "Player-1-0000BBBB", "Bee");
    expect(b.flush(Date.now())[0]?.layer).toBe("6835-11");
    seen(b, 3 + 31 * 60, "Player-1-0000CCCC", "Cee");
    expect(b.flush(Date.now())[0]?.layer).toBeUndefined();
  });
});
