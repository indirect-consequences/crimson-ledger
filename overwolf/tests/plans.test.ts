// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { sanitizeSource, deriveSource, fallbackSource } from "../src/core/source";
import { LayerDetector, layerKeyOf } from "../src/core/layers";
import { Batcher } from "../src/core/batcher";
import { validatePing, ValidationError } from "../src/core/validate";
import { layerOptions, matchLayers, applyFilters } from "../src/ledger/model";
import { locateWow, validateWowDir } from "../src/wow/locate";
import { MapsStore } from "../src/wow/maps-state";
import { mountBanner, LINK_TEXT } from "../src/app/ui/banner";
import { SettingsStore } from "../src/app/settings";
import { MemoryKeyValue } from "../src/platform/ports";
import { generateAndStore } from "../src/app/keygen";
import { ApiClient } from "../src/net/client";
import { ApiError } from "../src/net/errors";
import type { SweepContact } from "../src/core/types";
import { advLine, MAP_DUN } from "./fixtures";
import { FakeIo, T0, ev, json, scripted, seqBytes } from "./helpers";

describe("source name (plan 4)", () => {
  it("sanitizes", () => {
    expect(sanitizeSource("Ánn Marie")).toBe("Ann_Marie");
    expect(sanitizeSource("..")).toBe("");
    expect(sanitizeSource("日本語")).toBe("");
    expect(sanitizeSource("x".repeat(40))).toHaveLength(32);
    expect(sanitizeSource("O'Neil!!")).toBe("O_Neil");
  });
  it("derives name-realm from the owner and falls back stably", () => {
    expect(deriveSource("Ann-Realm-PvP-US", "-Realm-PvP-US", "abcdef123")).toBe("Ann-Realm");
    expect(deriveSource("", "", "abcdef123")).toBe("scout-abcdef");
    expect(deriveSource("日本-X", "", "0a0b0c0d")).toBe("scout-0a0b0c");
    expect(fallbackSource("zz")).toBe("scout-000000");
  });
  it("the batcher uses the owner once seen, the fallback before, and pings validate", () => {
    const b = new Batcher({ ruleset: "auto", installId: "deadbeef", randomBytes: seqBytes() });
    b.apply(ev(MAP_DUN));
    expect(b.source).toBe("scout-deadbe");
    b.apply(ev(advLine({ src: "Player-1-0000AAAA", srcName: "Ann-Realm-PvP-US", srcFlags: "0x511", x: -5000, y: 0, mapId: 1426 })));
    expect(b.source).toBe("Ann");                                    // realm joins the label once the suffix is detected
    const p = b.flush(T0)[0];
    expect(p?.source).toBe("Ann");                                       // no realm suffix detected yet from one name
    if (p) validatePing(p, T0);
  });
  it("settings: no source field, install id is created once", () => {
    const s = new SettingsStore(new MemoryKeyValue());
    expect("sourceName" in s.scout()).toBe(false);
    expect(s.shell().installId).toMatch(/^[0-9a-f]{16}$/);
    expect(s.shell().installId).toBe(s.shell().installId);
  });
});

const CREATURE = (zone: number, inst = 0) => `Creature-0-6835-${inst}-${zone}-1397-0001738601`;
const hit = (t: number, guid: string) => ev(`11/10/2026 15:11:${String(t).padStart(2, "0")}.000-6  SPELL_DAMAGE,Player-1-0000AAAA,"Ann",0x511,0x80000000,${guid},"Boar",0xa28,0x80000000,1,"x",0x1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0`);

describe("layers (plan 5)", () => {
  it("parses creature guids; instances and non-creatures give none", () => {
    expect(layerKeyOf(CREATURE(11))).toBe("6835-11");
    expect(layerKeyOf(CREATURE(11, 2))).toBe("");
    expect(layerKeyOf("Player-1-0000AAAA")).toBeNull();
    expect(layerKeyOf("Pet-0-6835-0-11-1-2")).toBeNull();
  });
  it("needs two sightings within 5 s, then keeps the layer through a single flap", () => {
    const d = new LayerDetector();
    expect(d.apply(hit(1, CREATURE(11)))).toBeNull();
    expect(d.apply(hit(3, CREATURE(11)))).toBe("6835-11");
    expect(d.apply(hit(4, CREATURE(12)))).toBeNull();                     // one stray sighting
    expect(d.layer).toBe("6835-11");
    expect(d.apply(hit(5, CREATURE(11)))).toBeNull();
    d.apply(hit(6, CREATURE(12)));
    expect(d.apply(hit(7, CREATURE(12)))).toBe("6835-12");
  });
  it("ignores events that do not involve me and sightings too far apart", () => {
    const d = new LayerDetector();
    d.apply(ev(`11/10/2026 15:11:01.000-6  SPELL_DAMAGE,Player-1-0000BBBB,"B",0x548,0x80000000,${CREATURE(11)},"Boar",0xa28,0x80000000,1,"x",0x1`));
    expect(d.layer).toBe("");
    d.apply(hit(1, CREATURE(11))); expect(d.apply(hit(30, CREATURE(11)))).toBeNull();
  });
  it("stamps ping, fixes and kills only when a layer is known; wire validation", () => {
    const b = new Batcher({ source: "s", ruleset: "pvp", randomBytes: seqBytes() });
    b.apply(ev(MAP_DUN));
    b.apply(hit(1, CREATURE(11))); b.apply(hit(2, CREATURE(11)));
    b.apply(ev(advLine({ src: "Player-1-0000BBBB", srcName: "B-R-PvP-US", srcFlags: "0x548", x: -5000, y: 0, mapId: 1426 })));
    const p = b.flush(T0)[0];
    expect(p?.layer).toBe("6835-11");
    expect(p?.contacts[0]?.fixes[0]?.layer).toBe("6835-11");
    if (p) { validatePing(p, T0); expect(() => validatePing({ ...p, layer: "x" }, T0)).toThrow(ValidationError); }
    const none = new Batcher({ source: "s", ruleset: "pvp", randomBytes: seqBytes() });
    none.apply(ev(MAP_DUN)); none.apply(ev(advLine({ src: "Player-1-0000BBBB", srcName: "B", srcFlags: "0x548", x: -5000, y: 0, mapId: 1426 })));
    expect(none.flush(T0)[0]?.layer).toBeUndefined();
  });
  const c = (layer: string | undefined, name = "N", seen = 1): SweepContact => ({ guid: name, name, reaction: "hostile", lastSeen: seen, mapId: 1, x: 1, y: 1, kind: "exact", layer });
  it("lists every seen layer with stable labels, searchable by label, uid or key", () => {
    const o = layerOptions([c("6835-12", "a", 5), c("6835-11", "b", 9), c("6835-11", "c", 1), c(undefined, "d")]);
    expect(o.map((x) => [x.label, x.key, x.count])).toEqual([["Layer 1", "6835-11", 2], ["Layer 2", "6835-12", 1]]);
    expect(matchLayers(o, "2").map((x) => x.key)).toEqual(["6835-12"]);
    expect(matchLayers(o, "layer 1").map((x) => x.key)).toEqual(["6835-11"]);
    expect(matchLayers(o, "11").map((x) => x.key)).toEqual(["6835-11"]);
    expect(matchLayers(o, "6835-12").map((x) => x.key)).toEqual(["6835-12"]);
    expect(matchLayers(o, "")).toHaveLength(2);
  });
  it("filters contacts by layer", () => {
    const l = [c("6835-11", "a"), c("6835-12", "b")];
    expect(applyFilters(l, { text: "", hideFriendly: false, staleMinutes: 0, layer: "6835-12" }, 2).map((x) => x.name)).toEqual(["b"]);
    expect(applyFilters(l, { text: "", hideFriendly: false, staleMinutes: 0 }, 2)).toHaveLength(2);
  });
  it("settings reject a malformed saved layer", () => {
    const s = new SettingsStore(new MemoryKeyValue());
    const cur = s.ledger();
    expect(s.saveLedger({ ...cur, apiKey: null, layer: "nope" }).ok).toBe(false);
    expect(s.saveLedger({ ...cur, apiKey: null, layer: "6835-11" }).ok).toBe(true);
  });
});

describe("generate key (plan 2, client side)", () => {
  const KEY = "clk_i_k3f9a2x1_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde";
  const api = (t: ReturnType<typeof scripted>["transport"]) => new ApiClient({ baseUrl: "https://a.example.com", apiKey: "old-key-12345", transport: t, sleep: async () => undefined });
  it("posts the scope, stores the new key without exposing it", async () => {
    const { transport, calls } = scripted(json({ keyId: "k", key: KEY, scope: "ingest", createdAt: 1, nextAllowedAt: 2 }, 201));
    const s = new SettingsStore(new MemoryKeyValue());
    const r = await generateAndStore("scout", api(transport), s, "me");
    expect(r).toEqual({ ok: true, nextAllowedAt: 2 });
    expect(JSON.parse(new TextDecoder().decode(calls[0]?.body))).toEqual({ scope: "ingest", label: "me" });
    expect(calls[0]?.url).toBe("https://a.example.com/v1/keys/self");
    expect(s.revealKey("scout")).toBe(KEY);
    expect(JSON.stringify(s.publicScout())).not.toContain("AbCdEf");
  });
  it("429 says one per day; other errors are redacted; a key that fails validation is not stored", async () => {
    const s = new SettingsStore(new MemoryKeyValue());
    const limited = scripted(json({ error: { code: "key_rate_limited", message: "x" } }, 429));
    const c = new ApiClient({ baseUrl: "https://a.example.com", apiKey: "k", transport: limited.transport, sleep: async () => undefined, now: () => 0, random: () => 0.5 });
    const r = await generateAndStore("ledger", c, s, "l");
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("one key per day") });
    const bad = await generateAndStore("ledger", { generateKey: async () => ({ keyId: "k", key: "short", scope: "view", createdAt: 0, nextAllowedAt: 0 }) }, s, "l");
    expect(bad.ok).toBe(false); expect(s.revealKey("ledger")).toBe("");
    const boom = await generateAndStore("ledger", { generateKey: async () => { throw new ApiError(500, "x", `leak ${KEY}`, ""); } }, s, "l");
    expect(JSON.stringify(boom)).not.toContain("AbCdEf");
  });
});

describe("WoW folder locator and banner (plan 3, M1)", () => {
  const D = "C:\\Program Files (x86)\\World of Warcraft";
  const install = (io: FakeIo, dir = D) => { io.existing.add(dir + "\\Data\\data"); io.existing.add(dir + "\\_retail_"); };
  it("validates layout and prefers the configured folder", async () => {
    const io = new FakeIo(); install(io); install(io, "E:\\Games\\WoW");
    expect((await validateWowDir(io, D)).products).toEqual(["_retail_"]);
    expect((await validateWowDir(io, "")).ok).toBe(false);
    expect((await validateWowDir(io, "C:\\empty")).reason).toMatch(/no Data/);
    io.existing.delete(D + "\\_retail_");
    expect((await validateWowDir(io, D)).reason).toMatch(/game version/);
    install(io);
    expect((await locateWow(io, "E:\\Games\\WoW"))?.dir).toBe("E:\\Games\\WoW");
    expect((await locateWow(io, ""))?.dir).toBe(D);
    expect(await locateWow(new FakeIo(), "")).toBeNull();
  });
  it("shows the alert with a clickable link, and hides when resolved", () => {
    const host = document.createElement("div"); document.body.append(host);
    const store = new MapsStore(); let clicks = 0;
    mountBanner(host, store, () => { clicks++; });
    expect(host.hidden).toBe(true);
    store.set({ kind: "wowNotFound" });
    expect(host.getAttribute("role")).toBe("alert");
    expect(host.textContent).toBe("World of Warcraft was not found in its default location. Please go to Settings > WoW folder.");
    const a = host.querySelector("a") as HTMLAnchorElement;
    expect(a.textContent).toBe(LINK_TEXT); expect(a.getAttribute("href")).toBe("#settings/wow-folder");
    a.click(); expect(clicks).toBe(1);
    store.set({ kind: "ready" }); expect(host.hidden).toBe(true);
    store.set({ kind: "building", done: 2, total: 77, zone: "Durotar" }); expect(host.textContent).toContain("2 of 77");
    store.set({ kind: "failed", reason: "boom" }); expect(host.textContent).toContain("boom");
  });
});
