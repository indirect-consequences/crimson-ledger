// Runs the self-test script Go injected into a real shell page (shell/boot TestSelftestScript_InNode).
// Usage: node selftest.mjs page.html state.json <mode>; mode "ok" | "reject" (ledger.loadSettings fails).
// Prints the arguments of the single selftestDone call (or null) as JSON.
import fs from "node:fs";
import { boot } from "../../web/domfake.mjs";

const [htmlPath, statePath, mode] = process.argv.slice(2);
const reports = [];
const api = {
  "scout.loadSettings": () => ({ ok: true }),
  "ledger.loadSettings": mode === "reject" ? () => Promise.reject(new Error("no")) : () => ({ ok: true }),
  selftestDone: (mounted, problem) => { reports.push([mounted, problem]); return true; },
};
const p = await boot({ html: fs.readFileSync(htmlPath, "utf8"), state: JSON.parse(fs.readFileSync(statePath, "utf8")), api });
(p.win.listeners.load || []).forEach((f) => f({ type: "load" }));
for (let i = 0; i < 600 && reports.length === 0; i++) {
  p.idle();
  p.T.tick(50);
  await p.settle();
}
console.log(JSON.stringify({ reports, scriptErrors: p.scriptErrors.length }));
