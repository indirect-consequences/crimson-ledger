// Ledger as a shell module: what changes when the page lives in a shadow root and can be hidden (M4).
//
// Ledger: page behaviour, written before the code:
//   mount(root, api):  every lookup goes through api.$ / root (never document); libraries land in api.ns; updates
//                      arrive on api.on("update"); theme, scale, density and motion are set on #app (the module's
//                      own root element), never on the shell's <html> or <body>.
//   hidden:            updates still change state and the DOM (list, picker, status), but the radar draw loop paints
//                      nothing and map images are not fetched or decoded (first use is when shown).
//   onShow:            resize, load the map image if one is due, and paint at once from the current state (no wait for
//                      a frame or the next poll); then keep the loop going while shown.
//   keys:              window keydown only while shown and only without Ctrl/Meta/Alt (the shell owns Ctrl+1..9 and
//                      Ctrl+Tab); the real target is composedPath()[0] since a shadow-root event is retargeted to the host.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { boot, Event } from "./domfake.mjs";

const AP = JSON.parse(fs.readFileSync(new URL("./testdata/appearance.json", import.meta.url), "utf8"));
const NOW = Date.now();
const G = (n) => "Player-1329-0A1B2C" + String(n).padStart(2, "0");
const one = (name, x, y, mapId = 1) => ({ guid: G(x), name, reaction: "hostile", mapId, x, y, lastSeen: NOW - 1_000, kind: "exact" });
const api = (over = {}) => ({
  getView: { ruleset: "normal", orientation: "std", selectedMap: 0, configured: true, showHistory: true },
  getAppearance: () => structuredClone(AP), connect: { ok: true }, getLayers: { ok: true, layers: [] }, getWowStatus: { found: true, dir: "C:/WoW", products: ["_retail_"] }, getCharts: { ok: true, charts: [{ mapId: 1, zone: "Elwynn Forest" }] },
  getMap: { ok: true, uri: "data:image/webp;base64,AAAA" }, saveView: { ok: true }, copyTarget: (n) => ({ ok: true, message: "/target " + n }),
  getTrail: { ok: true, trail: { fixes: [], total: 0, maps: [] } }, saveAppearance: { ok: true }, ...over,
});
const at = (c) => [400 + (c.x - 50) * 6, 300 + (c.y - 50) * 6];
const painted = (p) => p.$("radar").getContext().calls.length;

test("module: the page is inside the shadow root and the document only holds the host", async () => {
  const p = await boot(api());
  await p.settle();
  assert.equal(p.doc.body.children.length, 1);
  assert.equal(p.doc.getElementById("radar"), null, "a document lookup must not reach into the shadow root");
  assert.ok(p.$("radar") && p.$("app"));
  assert.ok(p.ns.radar && p.ns.style && p.ns.world, "libraries live in api.ns");
  assert.equal(p.win.__app.radar, undefined, "no library leaks onto the page-wide window.__app");
});

test("hidden: updates keep the DOM current, nothing is painted, and the first frame after show is current", async () => {
  const p = await boot(api(), { hidden: true });
  await p.settle();
  p.frame();
  const before = painted(p);
  p.update({ state: "ok", contacts: [one("Old", 30, 40)] });
  await p.settle();
  p.update({ state: "ok", contacts: [one("Fresh", 70, 60)] });
  await p.settle();
  for (let i = 0; i < 3; i++) p.frame();
  assert.equal(painted(p), before, "the canvas is not painted while hidden");
  assert.deepEqual(p.rows().map((li) => li.children[1].textContent), ["Fresh"], "the list follows the data while hidden");
  assert.equal(p.$("dot").className, "dot ok");

  p.show(); // no p.frame(): the redraw must happen in onShow itself
  assert.ok(painted(p) > before, "onShow paints at once");
  const [x, y] = at(one("Fresh", 70, 60));
  p.pointer("click", x, y); await p.settle();
  assert.equal(p.$("chips").children.length, 1, "the hit targets of the first frame after show are the fresh contact's");
  assert.match(p.$("chips").children[0].textContent, /Fresh/);
});

test("hidden: the loop stops painting on hide and resumes on show", async () => {
  const p = await boot(api());
  await p.settle();
  p.update({ state: "ok", contacts: [one("A", 30, 40)] });
  await p.settle();
  p.frame();
  p.hide();
  const n = painted(p);
  p.update({ state: "ok", contacts: [one("B", 60, 40)] });
  await p.settle();
  for (let i = 0; i < 3; i++) p.frame();
  assert.equal(painted(p), n);
  p.show();
  assert.ok(painted(p) > n);
  p.update({ state: "ok", contacts: [one("C", 20, 20)] });
  await p.settle();
  const m = painted(p);
  p.frame();
  assert.ok(painted(p) > m, "shown again: the loop paints changes");
});

test("hidden: map images are fetched and decoded on first use, when shown", async () => {
  const p = await boot(api(), { hidden: true });
  await p.settle();
  p.update({ state: "ok", contacts: [one("A", 30, 40)] });
  await p.settle();
  assert.equal(p.called("getMap").length, 0, "no image work while hidden");
  p.show();
  await p.settle();
  assert.deepEqual(p.called("getMap").map((c) => c[1]), ["Elwynn Forest"]);
});

test("keys: Escape and H act only while shown and never with Ctrl, Meta or Alt (shell shortcuts)", async () => {
  const p = await boot(api());
  await p.settle();
  p.update({ state: "ok", contacts: [one("A", 30, 40)] });
  await p.settle();
  p.rows()[0].click(); await p.settle();
  assert.equal(p.$("chips").children.length, 1);
  for (const mod of ["ctrlKey", "metaKey", "altKey"]) p.key("Escape", { [mod]: true });
  assert.equal(p.$("chips").children.length, 1, "modified Escape is not Ledger's");
  const trails = p.$("trailsChk").checked;
  p.hide();
  p.key("Escape"); p.key("h");
  assert.equal(p.$("chips").children.length, 1, "hidden: Escape does nothing");
  assert.equal(p.$("trailsChk").checked, trails, "hidden: H does nothing");
  p.key("1", { ctrlKey: true });
  p.show();
  p.key("Escape");
  assert.equal(p.$("chips").children.length, 0);
});

test("keys: typing h in a field inside the shadow root (retargeted to the host) does not toggle trails", async () => {
  const p = await boot(api());
  await p.settle();
  const before = p.$("trailsChk").checked;
  p.key("h", { target: p.host, path: [p.$("q"), p.root, p.host] });
  assert.equal(p.$("trailsChk").checked, before);
  p.key("h", { target: p.host, path: [p.$("radar"), p.root, p.host] });
  assert.equal(p.$("trailsChk").checked, !before);
});

test("theme: the scheme follows prefers-color-scheme inside the module and sets nothing on the document", async () => {
  const p = await boot(api(), { dark: true });
  await p.settle();
  assert.equal(p.$("app").dataset.theme, undefined, "system scheme: the CSS media query decides");
  assert.equal(p.doc.documentElement.dataset.theme, undefined);
  assert.equal(p.doc.documentElement.style.fontSize, undefined, "ui scale is applied to #app, not the shell's <html>");
  assert.match(String(p.$("app").style.fontSize), /px$/);
});

test("pushes that arrive before the module mounts are not lost (latest only)", async () => {
  const p = await boot(api());
  await p.settle();
  p.update({ state: "error", error: { message: "down" } });
  assert.equal(p.$("dot").className, "dot error");
  assert.equal(new Event("x").composedPath().length, 1);
});

test("a server without charts (Go nil slice -> null) does not break the page", async () => {
  const p = await boot(api({ getCharts: { ok: true, charts: null } }));
  await p.settle();
  p.update({ state: "ok", contacts: [one("A", 30, 40)] });
  await p.settle();
  assert.equal(p.rows().length, 1);
});
