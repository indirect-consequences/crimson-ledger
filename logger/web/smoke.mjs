// Smoke run used by logger/module (TestSmoke_RealScoutInNode): boots the page a real Shell built from the real Scout
// module, answers Scout's bindings with what the real Go bindings returned, switches to Ledger and back, and prints
// what it saw as JSON. Usage: node smoke.mjs page.html state.json answers.json
import fs from "node:fs";
import { boot } from "../../shell/web/domfake.mjs";

const [htmlPath, statePath, answersPath] = process.argv.slice(2);
const answers = JSON.parse(fs.readFileSync(answersPath, "utf8"));
const api = Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, () => structuredClone(v)]));
const p = await boot({ html: fs.readFileSync(htmlPath, "utf8"), state: JSON.parse(fs.readFileSync(statePath, "utf8")), api });
p.idle();
await p.settle();
const s = (id) => p.in("scout", id);
const seen = { scriptErrors: p.scriptErrors.length, logged: p.logged, first: p.selected()[0] };
seen.state = s("state").textContent;
seen.lines = s("c-lines").textContent;
seen.keyMasked = s("keyHost").children[0].type === "password";
seen.serverUrl = s("serverUrl").value;
p.tile("ledger").click();
await p.settle();
for (let i = 0; i < 3; i++) { p.T.tick(1000); await p.settle(); }
seen.pollsWhileHidden = p.called("scout.getStatus").length - 1;
seen.scoutShown = p.shown("scout");
console.log(JSON.stringify(seen));
