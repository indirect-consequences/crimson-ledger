import type { ScoutController } from "../scout-controller";
import type { SettingsStore } from "../settings";
import { clear, field, h, say } from "./dom";

const LABELS: Record<string, string> = { idle: "Idle", connecting: "Connecting", watching: "Watching", uploading: "Uploading", paused: "Paused", error: "Problem" };

export function ago(ms: number, now: number): string {
  if (!ms) return "never";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  return s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
}

export interface PaneHandle { el: HTMLElement; refresh(): void }

export function buildScoutPane(scout: ScoutController, settings: SettingsStore, now: () => number): PaneHandle {
  const state = h("strong", {}, "Idle"), reason = h("span", {}), dot = h("span", { class: "dot off" });
  const toggle = h("button", { type: "button" }, "Start");
  const counters = { lines: h("dd", {}, "0"), contacts: h("dd", {}, "0"), sent: h("dd", {}, "0"), queued: h("dd", {}, "0"), last: h("dd", {}, "never") };
  const activity = h("ul", { class: "activity" });
  const msg = h("p", { role: "status" });

  const p = settings.publicScout();
  const server = h("input", { type: "url", autocomplete: "off", spellcheck: "false", value: p.serverUrl });
  const key = h("input", { type: "password", autocomplete: "off", spellcheck: "false", placeholder: p.hasKey ? p.keyMask : "paste ingest key" });
  const logs = h("input", { type: "text", autocomplete: "off", spellcheck: "false", value: p.logsDir, placeholder: "auto-detect" });
  const ruleset = h("select", {}, ...[["auto", "Detect automatically"], ["normal", "Normal"], ["pvp", "PvP"], ["rp", "RP"], ["rppvp", "RP-PvP"]].map(([v, t]) => h("option", { value: v as string }, t as string)));
  ruleset.value = p.ruleset;
  const every = h("input", { type: "number", min: "500", max: "60000", step: "100", value: p.uploadIntervalMs });
  const auto = h("input", { type: "checkbox", checked: p.autoStart });

  const form = () => ({
    serverUrl: server.value.trim(), apiKey: key.value.trim() === "" ? null : key.value.trim(),
    logsDir: logs.value.trim(), ruleset: ruleset.value, uploadIntervalMs: Number(every.value), autoStart: auto.checked,
  });
  const save = (): boolean => {
    const r = settings.saveScout(form());
    say(msg, r.ok ? "Saved." : r.message, r.ok);
    if (r.ok) { key.value = ""; key.placeholder = settings.publicScout().keyMask; }
    return r.ok;
  };

  toggle.addEventListener("click", async () => {
    if (scout.status().running) { await scout.stop(); return refresh(); }
    if (!save()) return;
    const r = await scout.start();
    if (!r.ok) say(msg, r.message, false);
    refresh();
  });
  const save_ = h("button", { type: "button" }, "Save");
  save_.addEventListener("click", save);
  const gen = h("button", { type: "button" }, "Generate key");
  gen.addEventListener("click", async () => {
    if (!confirm("This revokes your current key and creates a new one. Continue?")) return;
    gen.disabled = true; say(msg, "Generating...", true);
    const r = await scout.generateKey();
    gen.disabled = false;
    say(msg, r.ok ? "New key saved." : r.message, r.ok);
    if (r.ok) key.placeholder = settings.publicScout().keyMask;
  });
  const test = h("button", { type: "button" }, "Test connection");
  test.addEventListener("click", async () => {
    if (!save()) return;
    say(msg, "Checking...", true);
    const r = await scout.testConnection();
    say(msg, r.ok ? "Connected." : r.message, r.ok);
  });

  function refresh(): void {
    const st = scout.status();
    state.textContent = LABELS[st.state] ?? st.state;
    dot.className = `dot ${st.state === "error" ? "bad" : st.state === "uploading" || st.state === "watching" ? "ok" : "off"}`;
    reason.textContent = st.reason ? ` — ${st.reason}` : "";
    toggle.textContent = st.running ? "Stop" : "Start";
    counters.lines.textContent = String(st.lines); counters.contacts.textContent = String(st.contacts);
    counters.sent.textContent = String(st.pingsSent);
    counters.queued.textContent = String(st.queued) + (st.dropped ? ` (${st.dropped} dropped)` : "");
    counters.last.textContent = ago(st.lastSuccess, now());
    clear(activity);
    for (const line of [...st.activity].reverse()) activity.append(h("li", {}, line));
  }

  const dl = h("dl", { class: "counters" },
    ...([["Lines read", counters.lines], ["Contacts", counters.contacts], ["Batches sent", counters.sent], ["Waiting", counters.queued], ["Last success", counters.last]] as const)
      .map(([t, d]) => h("div", {}, h("dt", {}, t), d)));
  const el = h("main", { class: "scout" },
    h("h1", {}, "Crimson Scout"),
    h("section", { "aria-live": "polite" }, h("div", { class: "line" }, dot, state, reason), h("div", { class: "buttons" }, toggle), dl),
    h("section", {}, h("h2", {}, "Settings"),
      field("Server address", server), field("API key", key),
      field("Combat log folder", logs), field("Realm type", ruleset), field("Upload every (milliseconds)", every),
      h("label", { class: "check" }, auto, "Start automatically"),
      h("div", { class: "buttons" }, save_, test, gen), msg),
    h("section", {}, h("h2", {}, "Activity"), activity));
  refresh();
  return { el, refresh };
}
