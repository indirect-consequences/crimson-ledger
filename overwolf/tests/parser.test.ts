import { describe, expect, it } from "vitest";
import { BadLineError, isContextLine, lineTime, parseLine, parseTime, splitCsv } from "../src/core/parser";
import { CAST, MAP_DUN, MAP_TN, SPELL, START, SWING, ZONE } from "./fixtures";

describe("parseLine", () => {
  it("reads a swing: adv block present, amount after it", () => {
    const e = parseLine(SWING);
    expect(e.type).toBe("SWING_DAMAGE");
    expect(e.src).toMatchObject({ guid: "Player-1-0000AAAA", name: "Alpha-Realm-PvP-US", flags: 0x518 });
    expect(e.dst.guid).toBe("Creature-0-6835-0-11-1397-0000F38640");
    expect(e.info).toMatchObject({ guid: "Player-1-0000AAAA", hp: 56, maxHp: 147, x: -5370.61, y: -224.12, mapId: 1426, level: 12, hasPos: true });
    expect(e.hasAmount).toBe(true);
    expect(e.amount).toBe(6);
    expect(e.isDamage).toBe(true);
  });
  it("reads a spell with 3 prefix params", () => {
    const e = parseLine(SPELL);
    expect(e.info?.guid).toBe("Player-1-0000AAAA");
    expect(e.info?.hp).toBe(83);
    expect(e.amount).toBe(32);
  });
  it("cast success has adv but no amount and a nil destination", () => {
    const e = parseLine(CAST);
    expect(e.info?.x).toBe(-8812.84);
    expect(e.hasAmount).toBe(false);
    expect(e.isDamage).toBe(false);
    expect(e.dst).toMatchObject({ guid: "", name: "" });
  });
  it("cast start has no adv block", () => {
    const e = parseLine(START);
    expect(e.info).toBeNull();
    expect(e.src.name).toBe("Gamma-Realm-PvP-US");
  });
  it("converts a -6 offset to UTC", () => {
    expect(parseLine(CAST).time).toBe(Date.UTC(2026, 10, 11, 0, 14, 19, 603));
  });
  it("zone change", () => { expect(parseLine(ZONE).zone).toBe("Dun Morogh"); });
  it("map change normalises min/max, x-range first", () => {
    expect(parseLine(MAP_DUN).map).toEqual({ id: 1426, name: "Dun Morogh", x0: -7160.416504, x1: -3877.083252, y0: -3122.916504, y1: 1802.083252 });
    expect(parseLine(MAP_TN).map).toMatchObject({ id: 1441, x0: -6899.999512, x1: -3966.666504, y0: -4833.333008, y1: -433.333313 });
  });
  it("short or non-numeric MAP_CHANGE yields no map", () => {
    expect(parseLine(`11/10/2026 15:10:53.403-6  MAP_CHANGE,1,"x",1,2`).map).toBeNull();
    expect(parseLine(`11/10/2026 15:10:53.403-6  MAP_CHANGE,1,"x",a,2,3,4`).map).toBeNull();
  });
  it("COMBAT_LOG_VERSION reports advanced logging", () => {
    expect(parseLine(`11/10/2026 15:10:53.403-6  COMBAT_LOG_VERSION,22,ADVANCED_LOG_ENABLED,1,BUILD_VERSION,1.2`).advancedEnabled).toBe(true);
    expect(parseLine(`11/10/2026 15:10:53.403-6  COMBAT_LOG_VERSION,22,ADVANCED_LOG_ENABLED,0`).advancedEnabled).toBe(false);
  });
  it("feign death is flagged unconscious", () => {
    const l = `11/10/2026 15:10:53.403-6  UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Player-1-0000AAAA,"A-R-PvP-US",0x518,0x80000000,1`;
    expect(parseLine(l).unconscious).toBe(true);
  });
  it("heal events are flagged and carry an amount", () => {
    const l = SPELL.replace("SPELL_DAMAGE", "SPELL_HEAL");
    const e = parseLine(l);
    expect(e.isHeal).toBe(true); expect(e.isDamage).toBe(false); expect(e.hasAmount).toBe(true);
  });
  it("*_LANDED is not damage; DAMAGE_SHIELD is", () => {
    expect(parseLine(SPELL.replace("SPELL_DAMAGE", "SPELL_DAMAGE_LANDED")).isDamage).toBe(false);
    expect(parseLine(SPELL.replace("SPELL_DAMAGE", "DAMAGE_SHIELD")).isDamage).toBe(true);
  });
  it("unknown prefix event scans for the adv block", () => {
    const l = CAST.replace("SPELL_CAST_SUCCESS", "FANCY_NEW_EVENT");
    expect(parseLine(l).info?.guid).toBe("Player-1-0000BBBB");
  });
  it("strips CR/LF", () => { expect(parseLine(ZONE + "\r\n").zone).toBe("Dun Morogh"); });

  it.each([
    ["no separator", "garbage"],
    ["bad timestamp", `13/40/2026 15:10:53.403-6  ZONE_CHANGE,0,"x",0`],
    ["empty record", "11/10/2026 15:10:53.403-6  "],
    ["unterminated quote", `11/10/2026 15:10:53.403-6  ZONE_CHANGE,0,"oops`],
    ["garbage after quote", `11/10/2026 15:10:53.403-6  ZONE_CHANGE,0,"a"b,0`],
  ])("rejects %s", (_n, line) => { expect(() => parseLine(line)).toThrow(BadLineError); });

  it("tolerates truncated combat lines without throwing", () => {
    expect(parseLine(`11/10/2026 15:10:53.403-6  SPELL_DAMAGE,Player-1-0000AAAA,"A",0x1`).info).toBeNull();
  });
  it("ignores NaN/Inf positions", () => {
    const l = SWING.replace("-5370.61,-224.12", "nan,inf");
    expect(parseLine(l).info?.hasPos).toBe(false);
  });
});

describe("parseTime", () => {
  it("handles offsets with minutes and positive sign", () => {
    expect(parseTime("1/2/2026 03:04:05.006+5:30")).toBe(Date.UTC(2026, 0, 2, 3, 4, 5, 6) - (5 * 3600 + 30 * 60) * 1000);
  });
  it("without an offset uses local time", () => {
    expect(parseTime("1/2/2026 03:04:05.5")).toBe(new Date(2026, 0, 2, 3, 4, 5, 500).getTime());
  });
  it("allows a leap second and truncates long fractions", () => {
    expect(() => parseTime("12/31/2026 23:59:60.000-0")).not.toThrow();
    expect(parseTime("1/1/2026 00:00:00.123456789-0")).toBe(Date.UTC(2026, 0, 1, 0, 0, 0, 123));
  });
  it.each(["", "1/1/2026", "1/1/2026 1:2", "0/1/2026 00:00:00-0", "1/1/2026 24:00:00-0", "1/1/2026 00:00:00.x-0", "1/1/2026 00:00:00-x"])("rejects %j", (s) => {
    expect(() => parseTime(s)).toThrow(BadLineError);
  });
});

describe("splitCsv", () => {
  it("honours quotes and doubled quotes", () => { expect(splitCsv(`a,"b,c","d""e",`)).toEqual(["a", "b,c", `d"e`, ""]); });
});

describe("catch-up helpers", () => {
  it("recognises context lines only", () => {
    expect(isContextLine(ZONE)).toBe(true);
    expect(isContextLine(MAP_DUN)).toBe(true);
    expect(isContextLine(SWING)).toBe(false);
  });
  it("lineTime reads only the stamp", () => {
    expect(lineTime(SWING)).toBe(Date.UTC(2026, 10, 10, 21, 11, 47, 75));
    expect(lineTime("nonsense")).toBeNull();
    expect(lineTime("x/y/z 1:2:3  A")).toBeNull();
  });
});
