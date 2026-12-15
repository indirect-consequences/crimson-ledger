import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Batcher } from "../src/core/batcher";
import { parseLine } from "../src/core/parser";
import { PVP_TABLES, instanceIdOf, isInstancedPvPInstance, isInstancedPvPMap, isInstancedPvPZone } from "../src/core/pvpzones";

const goSource = readFileSync(new URL("../../internal/domain/pvpzones.go", import.meta.url), "utf8");
const goBlock = (name: string): string => new RegExp(`var ${name} = map\\[[^\\]]+\\][^{]*\\{([\\s\\S]*?)\\n\\}`).exec(goSource)?.[1] ?? "";
const nums = (s: string): number[] => [...s.matchAll(/(\d+):/g)].map((m) => Number(m[1])).sort((a, b) => a - b);

describe("battleground and arena tables", () => {
  it("are identical to the Go tables the server uses", () => {
    expect([...PVP_TABLES.instanceIds].sort((a, b) => a - b)).toEqual([...new Set(nums(goBlock("pvpInstanceIDs")))]);
    expect([...PVP_TABLES.uiMapIds].sort((a, b) => a - b)).toEqual([...new Set(nums(goBlock("pvpUIMapIDs")))]);
    expect([...PVP_TABLES.zoneNames].sort()).toEqual([...goBlock("pvpZoneNames").matchAll(/"([^"]+)": true/g)].map((m) => m[1]).sort());
  });
  it("know the maps and leave the open world, dungeons and Forever's Ruins of Lordaeron alone", () => {
    for (const id of [30, 489, 529, 3005, 559, 562, 572]) expect(isInstancedPvPInstance(id)).toBe(true);
    for (const id of [0, 1, 34, 429, 2999, 3065, 2959]) expect(isInstancedPvPInstance(id)).toBe(false);
    expect(isInstancedPvPMap(1460)).toBe(true);
    expect(isInstancedPvPMap(1426)).toBe(false);
    expect(isInstancedPvPZone(" Warsong Gulch ")).toBe(true);
    expect(isInstancedPvPZone("Ruins of Lordaeron")).toBe(false);
    expect(instanceIdOf("Creature-0-6835-489-30111-1397-0000F38640")).toBe(489);
    expect(instanceIdOf("Creature-0-6835-0-11-1397-0000F38640")).toBe(0);
    expect(instanceIdOf("Player-1-0000AAAA")).toBeNull();
  });
});

describe("batcher records nothing in battlegrounds and arenas", () => {
  const ts = (s: number): string => `11/10/2026 15:11:${String(s).padStart(2, "0")}.000-6`;
  const mk = (): Batcher => new Batcher({ ruleset: "pvp", randomBytes: (n: number) => new Uint8Array(n).fill(7), installId: "i" } as never);
  const zone = (s: number, id: number, name: string) => parseLine(`${ts(s)}  ZONE_CHANGE,${id},"${name}",0`);
  const seen = (b: Batcher, s: number, guid: string, name: string): number => {
    b.apply(parseLine(`${ts(s)}  SPELL_CAST_SUCCESS,${guid},"${name}-Realm-PvP-US",0x548,0x80000000,0000000000000000,nil,0x80000000,0x80000000,1,"Bolt",0x1,${guid},0000000000000000,67,67,20,0,47,0,0,0,0,184,184,0,-8812.84,652.15,1453,0.69,60`));
    return b.flush(Date.now()).reduce((n, p) => n + p.contacts.length, 0);
  };
  it("by ZONE_CHANGE id, by arena name, and restores recording on leaving", () => {
    const b = mk();
    b.apply(parseLine(`${ts(0)}  MAP_CHANGE,1453,"Stormwind City",-7995.83,-9154.17,1722.92,-14.58`));
    b.apply(zone(0, 0, "Stormwind City"));
    expect(seen(b, 1, "Player-1-0000BBBB", "Bee")).toBe(1);
    b.apply(zone(2, 489, "Warsong Gulch"));
    expect(seen(b, 3, "Player-1-0000CCCC", "Cee")).toBe(0);
    b.apply(zone(4, 0, "Eastern Kingdoms"));
    expect(seen(b, 5, "Player-1-0000DDDD", "Dee")).toBe(1);
    b.apply(zone(6, 4242, "Nagrand Arena"));
    expect(seen(b, 7, "Player-1-0000EEEE", "Eee")).toBe(0);
    b.apply(zone(7, 0, "Tirisfal Glades"));
    b.apply(zone(8, 2999, "Ruins of Lordaeron"));
    expect(seen(b, 9, "Player-1-0000FFFF", "Eff")).toBe(1);
    b.apply(zone(10, 489, "Warsong Gulch"));
    b.apply(zone(11, 4242, "Silverwing Hold"));   // a sub-zone line inside the battleground changes nothing
    expect(seen(b, 12, "Player-1-0000GGGG", "Gee")).toBe(0);
    b.apply(parseLine(`${ts(13)}  SPELL_DAMAGE,Creature-0-6835-0-11-1397-0000F38640,"Seer",0xa48,0x80000000,Player-1-0000AAAA,"Alpha-Realm-PvP-US",0x511,0x80000000,9532,"Bolt",0x8`));
    expect(seen(b, 14, "Player-1-0000HHHH", "Hee")).toBe(1);   // an open-world creature: out again
  });
  it("by the instance field of creature GUIDs when the log starts inside", () => {
    const b = mk();
    b.apply(parseLine(`${ts(0)}  MAP_CHANGE,1453,"Stormwind City",-7995.83,-9154.17,1722.92,-14.58`));
    b.apply(parseLine(`${ts(1)}  SPELL_DAMAGE,Creature-0-6835-489-30111-1397-0000F38640,"Seer",0xa48,0x80000000,Player-1-0000AAAA,"Alpha-Realm-PvP-US",0x511,0x80000000,9532,"Bolt",0x8`));
    expect(seen(b, 2, "Player-1-0000BBBB", "Bee")).toBe(0);
  });
});
