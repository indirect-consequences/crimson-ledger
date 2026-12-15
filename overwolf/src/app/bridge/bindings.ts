// The functions the Go app's pages call (window["ledger.getView"], window["scout.start"], window["shell.state"] ...),
// answered from the background window's controllers with the same names and JSON shapes as the Go bindings
// (viewer/internal/app, logger/internal/app, internal/ui/settings, shell). The pages themselves are the Go pages.
import type { CrimsonApi } from "../main-window";
import { effectiveRuleset } from "../settings";
import { MASK, failure } from "../../net/errors";
import { MSG } from "../../scout/strings";
import { atoi, checkApiKey, checkRange, checkRuleset, checkServerUrl, formError, isLayerKey } from "./config-rules";
import { CANDIDATE_LOG_DIRS } from "../../scout/logfiles";
import { locateWow } from "../../wow/locate";
import { imageFile, type MapIndex } from "../../ledger/maps";
import type { IoPort } from "../../platform/ports";
import type { SweepContact } from "../../core/types";
import { appearanceView, type ViewStore } from "./view-store";
import { type Appearance, validTimeZone, validateAppearance } from "./appearance";

export interface BridgeDeps { api: CrimsonApi; view: ViewStore; io: IoPort; clipboard: (text: string) => void; baseUrl: string; fetchText: (url: string) => Promise<string> }

type Fn = (...a: never[]) => unknown;
const GUID_RE = /^(Player|Creature|Pet|Vehicle)-\d+-[0-9A-F]{4,16}$/;
const TARGET_RE = /^\p{L}[\p{L} '-]{0,23}$/u;
const SCOUT_ICON = "M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20zm0 4a6 6 0 1 1 0 12a6 6 0 1 1 0-12zm0 4a2 2 0 1 0 0 4a2 2 0 1 0 0-4z";
const LEDGER_ICON = "M12 3a9 9 0 1 0 9 9M12 7a5 5 0 1 0 5 5M12 12l6-6";
const FILE = "this app's own storage (Overwolf)";

type Status = "idle" | "ok" | "busy" | "warn" | "error";
const fail = failure;
const RULESETS = ["normal", "pvp", "rp", "rppvp"];

export function installBindings(d: BridgeDeps): { statuses(): Record<"scout" | "ledger", Status> } {
  const { api, view, io } = d;
  const { scout, ledger, settings } = api;
  const reg = (name: string, fn: Fn): void => { (window as unknown as Record<string, unknown>)[name] = fn; };

  // ---- shell ----
  const statuses = (): Record<"scout" | "ledger", Status> => {
    const s = scout.status();
    const sc: Status = s.state === "error" ? "error" : s.state === "watching" ? "ok" : s.state === "uploading" || s.state === "connecting" ? "busy" : s.state === "idle" && !s.running && s.reason !== "" && s.reason !== MSG.needSettings ? "warn" : "idle";
    const v = ledger.current();
    const lg: Status = !ledger.configured() ? "warn" : v.state === "ok" ? "ok" : v.state === "error" ? "warn" : v.state === "authFailed" || v.state === "failed" ? "error" : "idle";
    return { scout: sc, ledger: lg };
  };
  reg("shell.state", () => {
    const st = statuses();
    return {
      apps: [
        { id: "scout", title: "Crimson Scout", accent: "#c2410c", icon: SCOUT_ICON, image: new URL("ui/scout.png", d.baseUrl).href, order: 0, status: st.scout },
        { id: "ledger", title: "Crimson Ledger", accent: "#b91c1c", icon: LEDGER_ICON, image: new URL("ui/ledger.png", d.baseUrl).href, order: 1, status: st.ledger },
      ],
      selected: settings.shell().lastApp,
    };
  });
  reg("shell.select", (id: string) => { if (id === "scout" || id === "ledger") settings.saveShell({ lastApp: id }); });

  // ---- settings forms (shared shape: internal/ui/settings) ----
  const keyOf = (k: unknown): string | null => (typeof k === "string" && k !== MASK ? k.trim() : null);

  // ---- scout ----
  reg("scout.loadSettings", () => {
    const s = settings.scout();
    return { serverUrl: s.serverUrl, caFile: view.scoutCaFile(), ruleset: s.ruleset, extra: { logs_dir: s.logsDir, upload_interval_ms: String(s.uploadIntervalMs) }, hasKey: s.apiKey !== "", keyMask: MASK, file: FILE };
  });
  reg("scout.saveSettings", (f: { serverUrl: string; caFile: string; ruleset: string; extra: Record<string, string>; apiKey: string | null }) => {
    const old = settings.scout();
    const key = keyOf(f.apiKey) ?? old.apiKey;
    const interval = atoi(f.extra["upload_interval_ms"], old.uploadIntervalMs);
    const bad = formError(checkServerUrl("logger.json", f.serverUrl) ?? checkApiKey("logger.json", key) ?? checkRuleset("logger.json", f.ruleset)
      ?? checkRange("logger.json", "upload_interval_ms", interval, 500, 60000));
    if (!bad.ok) return bad;
    const r = settings.saveScout({ ...old, serverUrl: f.serverUrl, ruleset: f.ruleset, logsDir: f.extra["logs_dir"] ?? "", uploadIntervalMs: interval, apiKey: keyOf(f.apiKey) });
    if (r.ok) view.setScoutCaFile(f.caFile);
    return r;
  });
  reg("scout.revealKey", () => settings.revealKey("scout"));
  reg("scout.getStatus", () => scout.status());
  reg("scout.start", () => scout.start());
  reg("scout.stop", async () => { await scout.stop(); return { ok: true }; });
  reg("scout.testConnection", async () => { const r = await scout.testConnection(); return r.ok ? { ok: true, message: "connected" } : r; });
  reg("scout.generateKey", async () => { const r = await scout.generateKey(); return r.ok ? { ok: true, message: "New key saved. The old one no longer works." } : r; });
  reg("scout.pickFolder", () => ""); // Overwolf has no folder dialog: the page keeps the typed or detected path
  reg("scout.defaultLogsDir", async () => { for (const p of CANDIDATE_LOG_DIRS) if (await io.exists(p)) return p; return ""; });

  // ---- ledger: connection ----
  reg("ledger.loadSettings", () => {
    const s = settings.ledger(), x = view.get();
    return { serverUrl: s.serverUrl, caFile: x.caFile, ruleset: s.ruleset, extra: { poll_interval_s: String(x.pollIntervalS), wow_dir: s.wowDir }, hasKey: s.apiKey !== "", keyMask: MASK, file: FILE };
  });
  reg("ledger.saveSettings", (f: { serverUrl: string; caFile: string; ruleset: string; extra: Record<string, string>; apiKey: string | null }) => {
    const old = settings.ledger();
    const key = keyOf(f.apiKey) ?? old.apiKey;
    const poll = atoi(f.extra["poll_interval_s"], view.get().pollIntervalS);
    const bad = formError(checkServerUrl("viewer.json", f.serverUrl) ?? checkApiKey("viewer.json", key) ?? checkRuleset("viewer.json", f.ruleset)
      ?? checkRange("viewer.json", "poll_interval_s", poll, 5, 300));
    if (!bad.ok) return bad;
    const r = settings.saveLedger({ ...old, serverUrl: f.serverUrl, ruleset: f.ruleset, wowDir: (f.extra["wow_dir"] ?? "").trim(), apiKey: keyOf(f.apiKey) });
    if (r.ok) view.patch({ pollIntervalS: poll, caFile: f.caFile });
    return r;
  });
  reg("ledger.revealKey", () => settings.revealKey("ledger"));
  reg("ledger.connect", () => {
    if (!ledger.configured()) return { ok: false, code: "not_configured", message: "Connect to a server: enter its address and your view key." };
    return ledger.ensureConnected();
  });
  reg("ledger.testViewer", async () => { const r = await ledger.testConnection(); return r.ok ? { ok: true, message: "Server reachable, key accepted." } : r; });
  reg("ledger.generateKey", async () => { const r = await ledger.generateKey(); return r.ok ? { ok: true, message: "New key saved. The old one no longer works." } : r; });

  // ---- ledger: view prefs and look ----
  reg("ledger.getView", () => {
    const s = settings.ledger(), x = view.get();
    return { ruleset: effectiveRuleset(s.ruleset), orientation: x.orientation, selectedMap: s.selectedMap, showHistory: x.showHistory, layer: s.layer, configured: s.apiKey !== "" };
  });
  reg("ledger.saveView", (p: { orientation: string; selectedMap: number; showHistory: boolean; layer: string }) => {
    if (p.layer !== "" && !isLayerKey(p.layer)) return { ok: false, message: "Unknown layer." };
    settings.patchLedger({ selectedMap: p.selectedMap, layer: p.layer });
    view.patch({ orientation: p.orientation === "alt" ? "alt" : "std", showHistory: !!p.showHistory });
    return { ok: true };
  });
  reg("ledger.setRuleset", (rs: string) => {
    if (!RULESETS.includes(rs)) return { ok: false, code: "invalid_request", message: "unknown ruleset" };
    settings.patchLedger({ ruleset: rs });
    ledger.wake();
    return { ok: true };
  });
  reg("ledger.getAppearance", () => appearanceView(view.get()));
  reg("ledger.saveAppearance", (s: { appearance: Appearance; timeZone: string }) => {
    const bad = validateAppearance(s.appearance);
    if (bad) return { ok: false, code: "invalid_request", message: bad };
    if (!validTimeZone(s.timeZone)) return { ok: false, code: "invalid_request", message: "unknown time zone" };
    view.patch({ appearance: s.appearance, timeZone: s.timeZone });
    return { ok: true };
  });
  reg("ledger.resetAppearance", () => { view.patch({ appearance: {} }); return appearanceView(view.get()); });

  // ---- ledger: data ----
  const guarded = <T>(f: () => Promise<T>) => async (): Promise<T | { ok: false; message: string }> => { try { return await f(); } catch (e) { return fail(e); } };
  reg("ledger.getCharts", guarded(async () => ({ ok: true, charts: await ledger.charts() })));
  reg("ledger.getLayers", guarded(async () => ({ ok: true, layers: await ledger.layers() })));
  reg("ledger.search", async (q: string) => {
    if ([...q.trim()].length < 2) return { ok: true, players: [] };
    try { return { ok: true, players: await ledger.search(q) }; } catch (e) { return fail(e); }
  });
  reg("ledger.getTrail", async (guid: string, mapId: number) => {
    if (!GUID_RE.test(guid)) return { ok: false, code: "invalid_request", message: "not a player id" };
    try { return { ok: true, trail: await ledger.trail(guid, mapId) }; } catch (e) { return fail(e); }
  });
  reg("ledger.getBounty", async () => { try { return { ok: true, ranking: await ledger.bounty() }; } catch (e) { return fail(e); } });
  reg("ledger.copyTarget", (name: string) => {
    if (!TARGET_RE.test(name)) return { ok: false, code: "invalid_request", message: "name has characters that cannot be targeted" };
    const text = "/target " + name;
    try { d.clipboard(text); return { ok: true, message: text }; } catch { return { ok: false, code: "no_clipboard", message: text }; }
  });
  let mapIndex: Promise<MapIndex> | undefined;
  reg("ledger.getMap", async (zone: string) => {
    try {
      mapIndex ??= d.fetchText(new URL("maps/index.json", d.baseUrl).href).then((t) => JSON.parse(t) as MapIndex);
      const f = imageFile(await mapIndex, zone);
      return f ? { ok: true, uri: new URL("maps/" + f, d.baseUrl).href } : { ok: false };
    } catch { mapIndex = undefined; return { ok: false }; }
  });
  reg("ledger.getWowStatus", async () => { const w = await locateWow(io, settings.ledger().wowDir); return { found: !!w, dir: w?.dir ?? "", products: w?.products ?? [] }; });

  return { statuses };
}

/** The page's `update` channel: state changes always, contacts only when a new sweep brought them (like the Go poller). */
export function pushUpdates(api: CrimsonApi, push: (u: Record<string, unknown>) => void): void {
  let last: SweepContact[] | undefined;
  api.ledger.subscribe((v) => {
    if (v.state === "idle" || v.state === "failed") return;
    const u: Record<string, unknown> = { state: v.state };
    if (v.contacts !== last) { last = v.contacts; u["serverTime"] = v.serverTime; u["contacts"] = v.contacts; }
    if (v.error) u["error"] = v.error;
    push(u);
  });
  const v = api.ledger.current();
  if (v.state !== "idle" && v.state !== "failed") { last = v.contacts; push({ state: v.state, serverTime: v.serverTime, contacts: v.contacts }); }
}
