// Settings: validated on save, stored as JSON in the app's own origin storage. The API key is never returned to a
// page after it is saved (the UI gets a flag and a fixed mask); a null key on save means "keep the stored one".
import type { KeyValue } from "../platform/ports";
import { normalizeBaseUrl } from "../net/client";
import { MASK } from "../net/errors";
import { parseRuleset } from "../core/ruleset";
import { isLayerKey } from "./bridge/config-rules";

export interface ScoutSettings {
  serverUrl: string; apiKey: string; logsDir: string;
  ruleset: string;            // "auto" | normal | pvp | rp | rppvp
  uploadIntervalMs: number; autoStart: boolean;
}
export interface LedgerSettings {
  serverUrl: string; apiKey: string; ruleset: string; orientation: 0 | 90 | 180 | 270;
  labels: boolean; hideFriendly: boolean; staleMinutes: number; selectedMap: number; // 0 = auto
  layer: string;      // "" = all layers
  wowDir: string;     // "" = auto-detect
}
export interface ShellSettings { lastApp: "scout" | "ledger"; installId: string }

export const SCOUT_DEFAULTS: ScoutSettings = { serverUrl: "", apiKey: "", logsDir: "", ruleset: "auto", uploadIntervalMs: 2000, autoStart: true };
export const LEDGER_DEFAULTS: LedgerSettings = { serverUrl: "", apiKey: "", ruleset: "auto", orientation: 0, labels: true, hideFriendly: false, staleMinutes: 5, selectedMap: 0, layer: "", wowDir: "" };

export type PublicOf<T extends { apiKey: string }> = Omit<T, "apiKey"> & { hasKey: boolean; keyMask: string };
export type SaveResult = { ok: true } | { ok: false; message: string };

const KEY_RE = /^\S{8,200}$/;

export class SettingsStore {
  constructor(private kv: KeyValue) {}

  private read<T>(name: string, defaults: T): T {
    try { const raw = this.kv.get(name); return raw ? { ...defaults, ...(JSON.parse(raw) as Partial<T>) } : { ...defaults }; }
    catch { return { ...defaults }; }
  }

  scout(): ScoutSettings { return this.read("crimson.scout", SCOUT_DEFAULTS); }
  ledger(): LedgerSettings { return this.read("crimson.ledger", LEDGER_DEFAULTS); }
  shell(): ShellSettings {
    const s = this.read<ShellSettings>("crimson.shell", { lastApp: "scout", installId: "" });
    const installId = s.installId || newInstallId();
    if (!s.installId) this.kv.set("crimson.shell", JSON.stringify({ lastApp: s.lastApp, installId }));
    return { lastApp: s.lastApp === "ledger" ? "ledger" : "scout", installId };       // unknown falls back to scout
  }
  saveShell(s: { lastApp: "scout" | "ledger" }): void { this.kv.set("crimson.shell", JSON.stringify({ lastApp: s.lastApp === "ledger" ? "ledger" : "scout", installId: this.shell().installId })); }

  publicScout(): PublicOf<ScoutSettings> { const { apiKey, ...rest } = this.scout(); return { ...rest, hasKey: apiKey !== "", keyMask: MASK }; }
  publicLedger(): PublicOf<LedgerSettings> { const { apiKey, ...rest } = this.ledger(); return { ...rest, hasKey: apiKey !== "", keyMask: MASK }; }

  saveScout(next: Omit<ScoutSettings, "apiKey"> & { apiKey: string | null }): SaveResult {
    const old = this.scout();
    const bad = checkServer(next.serverUrl) ?? checkKey(next.apiKey)
      ?? (next.ruleset !== "auto" && !parseRuleset(next.ruleset) ? "Unknown realm type." : null)
      ?? (!(next.uploadIntervalMs >= 500 && next.uploadIntervalMs <= 60_000) ? "Upload interval must be 500 to 60000 ms." : null);
    if (bad) return { ok: false, message: bad };
    this.kv.set("crimson.scout", JSON.stringify({ ...next, apiKey: next.apiKey ?? old.apiKey }));
    return { ok: true };
  }

  saveLedger(next: Omit<LedgerSettings, "apiKey"> & { apiKey: string | null }): SaveResult {
    const old = this.ledger();
    const bad = checkServer(next.serverUrl) ?? checkKey(next.apiKey)
      ?? (next.ruleset !== "auto" && !parseRuleset(next.ruleset) ? "Unknown realm type." : null)
      ?? (![0, 90, 180, 270].includes(next.orientation) ? "Unknown orientation." : null)
      ?? (next.layer !== "" && !isLayerKey(next.layer) ? "Unknown layer." : null)
      ?? (next.wowDir.length > 260 ? "The WoW folder path is too long." : null);
    if (bad) return { ok: false, message: bad };
    this.kv.set("crimson.ledger", JSON.stringify({ ...next, apiKey: next.apiKey ?? old.apiKey }));
    return { ok: true };
  }

  /** Change fields the page edits without the settings form (map, layer ...). Key and server are untouched. */
  patchLedger(p: Partial<Omit<LedgerSettings, "apiKey" | "serverUrl">>): void { this.kv.set("crimson.ledger", JSON.stringify({ ...this.ledger(), ...p })); }

  /** Store a freshly generated key (never shown again). */
  setKey(app: "scout" | "ledger", key: string): SaveResult {
    const bad = checkKey(key);
    if (bad || key === "") return { ok: false, message: bad ?? "Empty key." };
    if (app === "scout") this.kv.set("crimson.scout", JSON.stringify({ ...this.scout(), apiKey: key }));
    else this.kv.set("crimson.ledger", JSON.stringify({ ...this.ledger(), apiKey: key }));
    return { ok: true };
  }

  revealKey(app: "scout" | "ledger"): string { return app === "scout" ? this.scout().apiKey : this.ledger().apiKey; }
}

function checkServer(url: string): string | null {
  if (url.trim() === "") return null;                 // allowed while setting up; start/connect then say what is missing
  try { normalizeBaseUrl(url); return null; } catch (e) { return (e as Error).message; }
}
function checkKey(k: string | null): string | null {
  return k === null || k === "" || KEY_RE.test(k) ? null : "The API key looks wrong (no spaces, 8 to 200 characters).";
}

const newInstallId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");

export const effectiveRuleset = (s: string): "normal" | "pvp" | "rp" | "rppvp" => parseRuleset(s === "auto" ? "pvp" : s) ?? "pvp";
