// Smoke run used by viewer/module/smoke_test.go: boots a shell page that a real Go Shell built with the real Ledger
// module (Scout is a shelltest fake), answers Ledger's boot calls with what the real Go bindings returned, applies a
// push exactly as Go's Eval sent it while Ledger is hidden, switches apps like a user and prints what it saw as JSON.
// Usage: node smoke.mjs page.html answers.json push.js
import fs from "node:fs";
import { bootShell } from "./domfake.mjs";

const [htmlPath, answersPath, pushPath] = process.argv.slice(2);
const answers = JSON.parse(fs.readFileSync(answersPath, "utf8"));
const api = { "scout.ping": (s) => "pong:scout:" + s, "ledger.saveView": { ok: true }, "ledger.saveAppearance": { ok: true } };
for (const [k, v] of Object.entries(answers)) api[k] = v;
const p = await bootShell({ html: fs.readFileSync(htmlPath, "utf8"), api });
const seen = { scriptErrors: p.scriptErrors, first: p.selected()[0] };
p.idle(); // the shell mounts the hidden apps after the first paint
await p.settle();
const cv = p.in("ledger", "radar");
const paints = () => cv.getContext().calls.length;
seen.ledgerMounted = !!p.root("ledger");
seen.ledgerShownAtBoot = p.shown("ledger");
seen.bootCalls = [...new Set(p.calls.map((c) => c[0]).filter((n) => n.startsWith("ledger.")))].sort();
seen.unprefixed = Object.keys(p.win).filter((k) => ["getView", "connect", "getCharts", "getAppearance"].includes(k));

// Hidden: a real push from Go arrives; the DOM follows, the canvas does not paint, no map image is fetched.
const before = paints();
p.eval(fs.readFileSync(pushPath, "utf8"));
await p.settle();
for (let i = 0; i < 3; i++) p.idle();
seen.hidden = {
  rows: p.in("ledger", "list").children.map((li) => li.children[1].textContent),
  dot: p.in("ledger", "dot").className,
  painted: paints() - before,
  getMap: p.called("ledger.getMap").length,
};

// Show Ledger: the redraw happens in the click itself (no frame run), with the pushed data.
const t0 = performance.now();
p.tile("ledger").click();
seen.switchMs = performance.now() - t0;
seen.shown = { selected: p.selected()[0], ledger: p.shown("ledger"), scout: p.shown("scout"), paintedOnShow: paints() - before };
await p.settle();
seen.getMapAfterShow = p.called("ledger.getMap").map((c) => c[1]);

// The shell's Ctrl+1 still switches back (Ledger does not swallow it), and Ledger's H does nothing while hidden.
const trails = p.in("ledger", "trailsChk").checked;
p.key("1", { ctrlKey: true });
seen.afterCtrl1 = p.selected()[0];
p.key("h");
seen.trailsUnchangedWhileHidden = p.in("ledger", "trailsChk").checked === trails;
await p.settle();
seen.logged = p.logged;
console.log(JSON.stringify(seen));
