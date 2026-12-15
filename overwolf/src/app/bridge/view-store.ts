// Settings the Go viewer keeps in viewer.json / logger.json that the shared SettingsStore does not hold.
import type { KeyValue } from "../../platform/ports";
import { COLOR_KEYS, TRACK_KEYS, presets, resolved, appearanceDefaults, type Appearance } from "./appearance";

export interface ViewExtras { orientation: "std" | "alt"; showHistory: boolean; timeZone: string; appearance: Appearance; pollIntervalS: number; caFile: string }
export const VIEW_DEFAULTS: ViewExtras = { orientation: "std", showHistory: false, timeZone: "", appearance: {}, pollIntervalS: 15, caFile: "" };

export class ViewStore {
  constructor(private kv: KeyValue) {}
  get(): ViewExtras {
    try { const raw = this.kv.get("crimson.ledger.view"); return { ...VIEW_DEFAULTS, ...(raw ? (JSON.parse(raw) as Partial<ViewExtras>) : {}) }; }
    catch { return { ...VIEW_DEFAULTS }; }
  }
  patch(p: Partial<ViewExtras>): void { this.kv.set("crimson.ledger.view", JSON.stringify({ ...this.get(), ...p })); }
  scoutCaFile(): string { return this.kv.get("crimson.scout.ca") ?? ""; }
  setScoutCaFile(v: string): void { this.kv.set("crimson.scout.ca", v); }
}

/** What getAppearance / resetAppearance return (AppearanceView in viewer/internal/app/appearance.go). */
export function appearanceView(x: ViewExtras): Record<string, unknown> {
  return { appearance: resolved(x.appearance), defaults: resolved({}), presets: presets(), colorKeys: COLOR_KEYS, trackKeys: TRACK_KEYS, timeZone: x.timeZone || "local" };
}
export { appearanceDefaults };
