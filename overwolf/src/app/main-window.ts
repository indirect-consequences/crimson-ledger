// The object the background window publishes to the desktop window (overwolf.windows.getMainWindow().crimson).
import type { LedgerController } from "./ledger-controller";
import type { ScoutController } from "./scout-controller";
import type { SettingsStore } from "./settings";
import type { ViewStore } from "./bridge/view-store";

export interface CrimsonApi { scout: ScoutController; ledger: LedgerController; settings: SettingsStore; view: ViewStore; version: string }
declare global { interface Window { crimson?: CrimsonApi } }
