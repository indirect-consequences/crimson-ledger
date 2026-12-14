import { describe, expect, it } from "vitest";
import { Namer, commonSuffix, isMine, kindOf, reactionOf } from "../src/core/units";
import { detectFromRawName, parseRuleset } from "../src/core/ruleset";

describe("flags and guids", () => {
  it("reaction: 0x1 or 0x10 friendly, else 0x40 hostile, else 0x20 neutral", () => {
    expect(reactionOf(0x511)).toBe("friendly");
    expect(reactionOf(0x548)).toBe("hostile");
    expect(reactionOf(0xa28)).toBe("neutral");
    expect(reactionOf(0x80000000)).toBe("unknown");
    expect(isMine(0x511)).toBe(true); expect(isMine(0x518)).toBe(false);
  });
  it("classifies guids", () => {
    expect(kindOf("Player-1-0000AAAA")).toBe("player");
    expect(kindOf("Creature-0-1")).toBe("npc"); expect(kindOf("Vehicle-0-1")).toBe("npc");
    expect(kindOf("Pet-0-1")).toBe("pet"); expect(kindOf("GameObject-0")).toBe("other");
  });
});

describe("Namer", () => {
  const names = ["Ann-Realm-PvP-US", "Bob-Realm-PvP-US", "Cy-Realm-PvP-US", "Di-Realm-PvP-US", "Ed-Realm-PvP-US", "Flo-Realm-PvP-US"];
  it("detects the shared suffix after six distinct names", () => {
    const n = new Namer();
    names.slice(0, 5).forEach((x) => n.observe(x));
    expect(n.realmSuffix).toBe("");
    n.observe(names[5] as string);
    expect(n.realmSuffix).toBe("-Realm-PvP-US");
    expect(n.display("Ann-Realm-PvP-US")).toBe("Ann");
  });
  it("a configured suffix wins and is normalised with a leading dash", () => {
    const n = new Namer("Realm-PvP-US");
    names.forEach((x) => n.observe("X-" + x));
    expect(n.realmSuffix).toBe("-Realm-PvP-US");
  });
  it("display swaps remaining dashes for spaces", () => { expect(new Namer().display("Mary-Ann")).toBe("Mary Ann"); });
  it("ignores duplicates and empties", () => {
    const n = new Namer(); for (let i = 0; i < 10; i++) n.observe("Same-A-B"); n.observe("");
    expect(n.realmSuffix).toBe("");
  });
  it("commonSuffix always leaves one token as the name", () => {
    expect(commonSuffix(["A-B", "A-B"])).toBe("-B");
    expect(commonSuffix(["A", "A"])).toBe("");
    expect(commonSuffix([])).toBe("");
  });
});

describe("ruleset", () => {
  it.each([["PvP", "pvp"], [" rp ", "rp"], ["rp-pvp", "rppvp"], ["RP_PVP", "rppvp"], ["rp pvp", "rppvp"], ["Normal", "normal"]])("parses %j", (s, want) => {
    expect(parseRuleset(s)).toBe(want);
  });
  it("rejects unknown", () => { expect(parseRuleset("hardcore")).toBeNull(); expect(parseRuleset("auto")).toBeNull(); });
  it("detects from a raw name and ignores the character name", () => {
    expect(detectFromRawName("First-Last-PvP-US")).toBe("pvp");
    expect(detectFromRawName("Rp-Realm-Normal-EU")).toBe("normal");
    expect(detectFromRawName("Rp-Realm")).toBeNull();                  // first token is the name, never a realm
    expect(detectFromRawName("Ann-Realm-RP-PvP")).toBe("rppvp");
    expect(detectFromRawName("Ann")).toBeNull();
  });
});
