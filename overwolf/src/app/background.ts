// Background window: wires production adapters, starts both apps, and opens the desktop window. No UI here.
import { LedgerController, ledgerClientFactory } from "./ledger-controller";
import { ScoutController, clientFactory } from "./scout-controller";
import { SettingsStore } from "./settings";
import { OverwolfGame, OverwolfIo } from "../platform/overwolf-adapters";
import { SafeLocalStorage } from "../platform/ports";
import { fetchTransport, gzip, randomBytes } from "../platform/transport";
import { IdbOutboxStore } from "../scout/outbox";
import type { CrimsonApi } from "./main-window";

declare const __APP_VERSION__: string;

const settings = new SettingsStore(new SafeLocalStorage());
const scout = new ScoutController({
  settings, io: new OverwolfIo(), outboxStore: new IdbOutboxStore(),
  makeClient: clientFactory(fetchTransport, gzip), now: Date.now, randomBytes,
});
const ledger = new LedgerController({ settings, makeClient: ledgerClientFactory(fetchTransport), now: Date.now });
const api: CrimsonApi = { scout, ledger, settings, version: typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev" };
window.crimson = api;

function showDesktop(): void {
  overwolf.windows.obtainDeclaredWindow("desktop", (r) => { if (r.success && r.window) overwolf.windows.restore(r.window.id); });
}

// Both apps run from launch, whichever tile is shown (docs/PLAN.md section 4).
if (scout.autoStartWanted()) void scout.start();
if (ledger.configured()) ledger.connect();

overwolf.extensions.onAppLaunchTriggered.addListener(showDesktop);
const game = new OverwolfGame();
game.onRunningChanged((running) => { if (running && scout.autoStartWanted()) void scout.start(); });
showDesktop();
