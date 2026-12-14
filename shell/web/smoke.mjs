// Smoke run used by shell/page_test.go (TestSmoke_RealShellPageInNode): boots a page and a state that a real Go Shell
// produced, switches apps the way a user would, and prints what it saw as JSON. Usage: node smoke.mjs page.html state.json
import fs from "node:fs";
import { boot } from "./domfake.mjs";

const [htmlPath, statePath] = process.argv.slice(2);
const p = await boot({ html: fs.readFileSync(htmlPath, "utf8"), state: JSON.parse(fs.readFileSync(statePath, "utf8")) });
const seen = { tiles: p.tiles().map((t) => t.getAttribute("data-app")), first: p.selected()[0], scriptErrors: p.scriptErrors.length };
p.idle();
seen.mounted = seen.tiles.filter((id) => p.root(id));
p.in("scout", "field").value = "kept";
const t0 = performance.now();
p.tile("ledger").click();
seen.switchMs = performance.now() - t0;
seen.afterClick = { selected: p.selected()[0], ledgerShown: p.shown("ledger"), scoutShown: p.shown("scout") };
p.key("1", { ctrlKey: true });
seen.afterCtrl1 = p.selected()[0];
seen.fieldKept = p.in("scout", "field").value;
seen.dots = Object.fromEntries(seen.tiles.map((id) => [id, p.tile(id).children.find((c) => c.className === "dot").getAttribute("data-status")]));
await p.settle();
seen.selectCalls = p.called("shell.select").map((c) => c[1]);
console.log(JSON.stringify(seen));
