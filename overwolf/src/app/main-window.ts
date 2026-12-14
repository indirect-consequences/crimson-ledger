// The object the background window publishes to the desktop window (overwolf.windows.getMainWindow().crimson).
import type { LedgerController } from "./ledger-controller";
import type { ScoutController } from "./scout-controller";
import type { SettingsStore } from "./settings";

export interface CrimsonApi { scout: ScoutController; ledger: LedgerController; settings: SettingsStore; version: string }
declare global { interface Window { crimson?: CrimsonApi } }
