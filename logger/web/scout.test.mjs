// The Scout page as a shell module: the real shell page (logger/web/testdata/page.html, built by Go from the real
// Scout module and the shell's fake Ledger; refresh with `go test ./logger/module -run TestPageFixture -update`),
// driven through the shell's fake DOM.
//
// Page logic, validated on paper before the code:
//   mount:   v = await api.call("loadSettings"); fill the fields; "Saved in <file>"; key field in #keyHost
//            (keyfield.mount("keyHost", ..., {$: api.$}); reveal = api.call("revealKey"));
//            logs_dir empty -> api.call("defaultLogsDir"); then poll()
//   poll:    st = await api.call("getStatus") -> render; next poll POLL_MS (1 s) after this one ends (setTimeout chain,
//            never two at once, a failure only waits for the next one). Never stops, also while hidden.
//   render:  label, dot class, " — reason", counters, queued (+ dropped), last success, activity newest first,
//            toggle text Start/Stop from st.running
//   toggle:  running -> api.call("stop"), poll; else save(); refused -> message, no start; ok -> api.call("start"),
//            a refusal shows its message; then poll
//   save:    api.call("saveSettings", form) where form = fields + extra + apiKey (null when unchanged) -> "Saved." / message
//   test:    save first; "Checking..."; api.call("testConnection") -> "Connected." / message
//   pick:    api.call("pickFolder") -> a path fills logs_dir, "" (cancelled) changes nothing
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { boot } from "../../shell/web/domfake.mjs";

const FIXTURE = fs.readFileSync(new URL("./testdata/page.html", import.meta.url), "utf8");
const MASK = "••••••••";
const APPS = [
  { id: "scout", title: "Crimson Scout", accent: "#c2410c", icon: "M4 4h16v16H4z", order: 0, status: "idle" },
  { id: "ledger", title: "Crimson Ledger", accent: "#b91c1c", icon: "M4 4h16v16H4z", order: 1, status: "ok" },
];

const status = (o = {}) => ({ state: "idle", reason: "", running: false, lines: 0, contacts: 0, pingsSent: 0, queued: 0, dropped: 0, lastSuccess: 0, activity: [], ...o });
const view = (o = {}) => ({ serverUrl: "https://x.example", caFile: "", ruleset: "auto", hasKey: true, keyMask: MASK, file: "~/.crimson-ledger/logger.json", extra: { logs_dir: "", upload_interval_ms: "2000" }, ...o });

async function scout(api = {}) {
  let st = status();
  const handlers = {
    "scout.loadSettings": () => view(),
    "scout.defaultLogsDir": "C:/WoW/Logs",
    "scout.getStatus": () => st,
    "scout.saveSettings": { ok: true },
    "scout.start": { ok: true },
    "scout.stop": { ok: true },
    "scout.testConnection": { ok: true, message: "connected" },
    "scout.generateKey": { ok: true, message: "New key saved. The old one no longer works." },
    "scout.pickFolder": "D:/Logs",
    "scout.revealKey": "clk_i_real",
    ...api,
  };
  const p = await boot({ html: FIXTURE, state: { apps: APPS, selected: "scout" }, api: handlers });
  p.idle();
  await p.settle();
  p.setStatus = (o) => { st = status(o); };
  p.s = (id) => p.in("scout", id);
  p.click = async (id) => { p.s(id).click(); await p.settle(); };
  p.poll = async (ms = 1000) => { p.T.tick(ms); await p.settle(); };
  return p;
}

test("mount: no script errors, settings loaded into the shadow root, default logs folder filled in", async () => {
  const p = await scout();
  assert.equal(p.scriptErrors.length, 0);
  assert.deepEqual(p.logged, []);
  assert.equal(p.s("serverUrl").value, "https://x.example");
  assert.equal(p.s("upload_interval_ms").value, "2000");
  assert.equal(p.s("ruleset").value, "auto");
  assert.equal(p.s("logs_dir").value, "C:/WoW/Logs");
  assert.equal(p.s("file").textContent, "Saved in ~/.crimson-ledger/logger.json");
  assert.equal(p.called("scout.loadSettings").length, 1);
  assert.equal(p.called("scout.defaultLogsDir").length, 1);
});

test("mount: a saved logs folder is kept (no discovery call)", async () => {
  const p = await scout({ "scout.loadSettings": () => view({ extra: { logs_dir: "E:/x", upload_interval_ms: "" } }) });
  assert.equal(p.s("logs_dir").value, "E:/x");
  assert.equal(p.called("scout.defaultLogsDir").length, 0);
});

test("key field: mounted inside the shadow root, masked; reveal goes through scout.revealKey", async () => {
  const p = await scout();
  const host = p.s("keyHost");
  assert.equal(host.className, "keyfield");
  const [input, btn] = host.children;
  assert.equal(input.type, "password");
  assert.equal(input.value, MASK);
  btn.click();
  await p.settle();
  assert.equal(input.value, "clk_i_real");
  assert.equal(p.called("scout.revealKey").length, 1);
});

test("status: first poll after load renders state, reason, counters and activity newest first", async () => {
  const p = await scout({ "scout.getStatus": () => status({ state: "uploading", reason: "Reading", running: true, lines: 12, contacts: 3, pingsSent: 2, queued: 1, dropped: 4, lastSuccess: Date.now(), activity: ["a", "b"] }) });
  assert.equal(p.called("scout.getStatus").length, 1);
  assert.equal(p.s("state").textContent, "Uploading");
  assert.equal(p.s("dot").className, "dot uploading");
  assert.equal(p.s("reason").textContent, " — Reading");
  assert.equal(p.s("c-lines").textContent, "12");
  assert.equal(p.s("c-contacts").textContent, "3");
  assert.equal(p.s("c-sent").textContent, "2");
  assert.equal(p.s("c-queued").textContent, "1 (4 dropped)");
  assert.equal(p.s("c-last").textContent, "0 s ago");
  assert.deepEqual(p.s("activity").children.map((li) => li.textContent), ["b", "a"]);
  assert.equal(p.s("toggle").textContent, "Stop");
});

test("status: unknown state shows as-is; never succeeded shows never", async () => {
  const p = await scout({ "scout.getStatus": () => status({ state: "weird" }) });
  assert.equal(p.s("state").textContent, "weird");
  assert.equal(p.s("c-last").textContent, "never");
  assert.equal(p.s("toggle").textContent, "Start");
});

test("poll: every second, and it keeps going while Scout is hidden (Ledger selected)", async () => {
  const p = await scout();
  await p.poll();
  assert.equal(p.called("scout.getStatus").length, 2);
  p.tile("ledger").click();
  await p.settle();
  assert.equal(p.shown("scout"), false);
  p.setStatus({ state: "uploading", running: true, lines: 99 });
  for (let i = 0; i < 3; i++) await p.poll();
  assert.equal(p.called("scout.getStatus").length, 5);
  assert.equal(p.s("c-lines").textContent, "99", "the hidden DOM is current");
  p.tile("scout").click();
  await p.settle();
  assert.equal(p.s("state").textContent, "Uploading", "shown at once, no wait for the next poll");
});

test("poll: never two at once; a failed poll is followed by the next one", async () => {
  let n = 0;
  let release;
  const p = await scout({
    "scout.getStatus": () => {
      n++;
      if (n === 2) return new Promise((r) => { release = r; });
      if (n === 3) throw new Error("closing");
      return status({ lines: n });
    },
  });
  await p.poll(); // #2 hangs
  await p.poll(5000);
  assert.equal(n, 2);
  release(status());
  await p.settle();
  await p.poll(); // #3 fails
  await p.poll(); // #4 still comes
  assert.equal(n, 4);
  assert.equal(p.s("c-lines").textContent, "4");
});

test("start: saves the form first (apiKey null when unchanged), then starts and polls", async () => {
  const p = await scout();
  p.s("serverUrl").value = "https://y.example";
  await p.click("toggle");
  const [save] = p.called("scout.saveSettings");
  assert.deepEqual(JSON.parse(JSON.stringify(save[1])), { serverUrl: "https://y.example", caFile: "", ruleset: "auto", extra: { logs_dir: "C:/WoW/Logs", upload_interval_ms: "2000" }, apiKey: null });
  assert.equal(p.called("scout.start").length, 1);
  assert.equal(p.called("scout.getStatus").length, 2);
});

test("start: a typed key is sent as the new key", async () => {
  const p = await scout();
  const input = p.s("keyHost").children[0];
  input.dispatchEvent(new (await import("../../shell/web/domfake.mjs")).Event("beforeinput"));
  input.value = "clk_i_new";
  input.dispatchEvent(new (await import("../../shell/web/domfake.mjs")).Event("input"));
  await p.click("toggle");
  assert.equal(p.called("scout.saveSettings")[0][1].apiKey, "clk_i_new");
});

test("validation: a refused save shows its message and does not start", async () => {
  const p = await scout({ "scout.saveSettings": { ok: false, message: "server address must start with https://" } });
  await p.click("toggle");
  assert.equal(p.s("msg").textContent, "server address must start with https://");
  assert.equal(p.s("msg").className, "bad");
  assert.equal(p.called("scout.start").length, 0);
});

test("start refused by Go: its message is shown", async () => {
  const p = await scout({ "scout.start": { ok: false, message: "Choose the folder" } });
  await p.click("toggle");
  assert.equal(p.s("msg").textContent, "Choose the folder");
  assert.equal(p.s("msg").className, "bad");
});

test("stop: when running the button stops (no save) and polls", async () => {
  const p = await scout({ "scout.getStatus": () => status({ state: "watching", running: true }) });
  assert.equal(p.s("toggle").textContent, "Stop");
  await p.click("toggle");
  assert.equal(p.called("scout.stop").length, 1);
  assert.equal(p.called("scout.saveSettings").length, 0);
  assert.equal(p.called("scout.start").length, 0);
});

test("settings: Save says Saved.; Test connection saves then reports", async () => {
  const p = await scout();
  await p.click("save");
  assert.equal(p.s("msg").textContent, "Saved.");
  assert.equal(p.s("msg").className, "good");
  await p.click("test");
  assert.equal(p.called("scout.saveSettings").length, 2);
  assert.equal(p.called("scout.testConnection").length, 1);
  assert.equal(p.s("msg").textContent, "Connected.");
});

test("settings: a failed connection test shows Go's message", async () => {
  const p = await scout({ "scout.testConnection": { ok: false, message: "could not reach the server" } });
  await p.click("test");
  assert.equal(p.s("msg").textContent, "could not reach the server");
  assert.equal(p.s("msg").className, "bad");
});

test("browse: a picked folder fills logs_dir; cancel keeps it", async () => {
  const p = await scout();
  await p.click("pick");
  assert.equal(p.s("logs_dir").value, "D:/Logs");
  const q = await scout({ "scout.pickFolder": "" });
  await q.click("pick");
  assert.equal(q.s("logs_dir").value, "C:/WoW/Logs");
});

test("isolation: Scout's ids live in its shadow root, not in the document", async () => {
  const p = await scout();
  assert.equal(p.doc.getElementById("toggle"), null);
  assert.ok(p.s("toggle"));
});

test("generate key: needs a second click to confirm, then saves first, asks Go, shows its message and reloads the settings", async () => {
  const p = await scout();
  await p.click("genkey");
  assert.equal(p.called("scout.generateKey").length, 0, "the first click only asks for confirmation");
  assert.match(p.s("genkey").textContent, /revokes/);
  const loads = p.called("scout.loadSettings").length;
  await p.click("genkey");
  assert.equal(p.called("scout.saveSettings").length, 1);
  assert.equal(p.called("scout.generateKey").length, 1);
  assert.equal(p.s("msg").textContent, "New key saved. The old one no longer works.");
  assert.equal(p.s("msg").className, "good");
  assert.equal(p.s("genkey").textContent, "Generate key");
  assert.equal(p.called("scout.loadSettings").length, loads + 1);
});

test("generate key: a refusal (one per day) is shown and nothing is reloaded", async () => {
  const p = await scout({ "scout.generateKey": { ok: false, message: "You can generate one key per day. Try again later." } });
  await p.click("genkey"); await p.click("genkey");
  assert.equal(p.s("msg").textContent, "You can generate one key per day. Try again later.");
  assert.equal(p.s("msg").className, "bad");
});
