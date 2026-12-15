// Background window: wires production adapters, starts both apps, and opens the desktop window. No UI here.
import { LedgerController, ledgerClientFactory } from "./ledger-controller";
import { ScoutController, clientFactory } from "./scout-controller";
import { SettingsStore } from "./settings";
import { OverwolfFiles, OverwolfGame, OverwolfIo, settingsFilePath } from "../platform/overwolf-adapters";
import { FileKeyValue } from "../platform/file-kv";
import { SafeLocalStorage, type KeyValue } from "../platform/ports";
import { fetchTransport, gzip, randomBytes } from "../platform/transport";
import { IdbOutboxStore } from "../scout/outbox";
import { ViewStore } from "./bridge/view-store";
import "./main-window";

declare const __APP_VERSION__: string;

/** Settings live in a file outside Overwolf's app storage, so removing and reinstalling the app keeps them. If the file
 * location is unavailable, fall back to localStorage (settings then last only as long as the install). */
async function openSettings(): Promise<KeyValue> {
  const legacy = new SafeLocalStorage();
  const path = settingsFilePath();
  return path ? FileKeyValue.open(new OverwolfFiles(), path, legacy) : legacy;
}

function showDesktop(): void {
  overwolf.windows.obtainDeclaredWindow("desktop", (r) => { if (r.success && r.window) overwolf.windows.restore(r.window.id); });
}

async function main(): Promise<void> {
  const kv = await openSettings();
  const settings = new SettingsStore(kv);
  const view = new ViewStore(kv);
  const scout = new ScoutController({
    settings, io: new OverwolfIo(), outboxStore: new IdbOutboxStore(),
    makeClient: clientFactory(fetchTransport, gzip), now: Date.now, randomBytes,
  });
  const ledger = new LedgerController({ settings, makeClient: ledgerClientFactory(fetchTransport), now: Date.now, pollIntervalMs: () => view.get().pollIntervalS * 1000 });
  window.crimson = { scout, ledger, settings, view, version: typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev" };

  // Both apps run from launch, whichever tile is shown (docs/PLAN.md section 4).
  if (scout.autoStartWanted()) void scout.start();
  if (ledger.configured()) ledger.connect();

  overwolf.extensions.onAppLaunchTriggered.addListener(showDesktop);
  new OverwolfGame().onRunningChanged((running) => { if (running && scout.autoStartWanted()) void scout.start(); });
  showDesktop();
}

void main();
