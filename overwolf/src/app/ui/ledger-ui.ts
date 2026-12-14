import type { LedgerController, LedgerView } from "../ledger-controller";
import type { SettingsStore } from "../settings";
import { draw, type Ctx2D } from "../../ledger/radar";
import { ImageCache, imageFile, type MapIndex } from "../../ledger/maps";
import { age, applyFilters, autoMap, bountyRows, group, hitTest, layerOptions, mapOptions, matchLayers, type View } from "../../ledger/model";
import type { Chart, SweepContact } from "../../core/types";
import { safeMessage } from "../../net/errors";
import { clear, field, h, say } from "./dom";
import type { PaneHandle } from "./scout-ui";

export function buildLedgerPane(ledger: LedgerController, settings: SettingsStore, now: () => number): PaneHandle & { onShow(): void; focusWowFolder(): void } {
  const s0 = settings.publicLedger();
  let charts: Chart[] = [];
  let selected = "";
  let tab: "radar" | "bounty" | "settings" = ledger.configured() ? "radar" : "settings";
  let mapIndex: MapIndex | undefined;
  const images = new ImageCache<HTMLImageElement>();
  const view: View = { w: 640, h: 427, orientation: s0.orientation };

  const status = h("p", { class: "status", role: "status" });
  const mapSel = h("select", { "aria-label": "Map" });
  const rulesetSel = h("select", { "aria-label": "Realm type" }, ...[["auto", "Auto"], ["normal", "Normal"], ["pvp", "PvP"], ["rp", "RP"], ["rppvp", "RP-PvP"]].map(([v, t]) => h("option", { value: v as string }, t as string)));
  rulesetSel.value = s0.ruleset;
  const layerSel = h("select", { "aria-label": "Layer" });
  const searchIn = h("input", { type: "search", placeholder: "Search players", "aria-label": "Search players" });
  const hideFriendly = h("input", { type: "checkbox", checked: s0.hideFriendly });
  const labels = h("input", { type: "checkbox", checked: s0.labels });
  const canvas = h("canvas", { width: view.w, height: view.h, "aria-label": "Radar" });
  const tip = h("div", { class: "tip", hidden: true });
  const list = h("ul", { class: "contacts" });
  const bounty = h("ol", { class: "bounty" });
  const tabs = h("div", { class: "subtabs", role: "tablist" });
  const pages = { radar: h("div", { class: "page" }), bounty: h("div", { class: "page" }), settings: h("div", { class: "page" }) };

  const saveView = (): void => {
    const cur = settings.ledger();
    settings.saveLedger({ ...cur, apiKey: null, ruleset: rulesetSel.value, hideFriendly: hideFriendly.checked, labels: labels.checked, orientation: view.orientation, selectedMap: Number(mapSel.value) || 0, layer: layerSel.value });
  };

  function filtered(): SweepContact[] {
    const v = ledger.current();
    const cur = settings.ledger();
    return applyFilters(v.contacts, { text: layerMatches().length > 0 && /^(layer\s*)?\d+(-\d+)?$/i.test(searchIn.value.trim()) ? "" : searchIn.value, hideFriendly: hideFriendly.checked, staleMinutes: cur.staleMinutes, layer: layerSel.value }, now());
  }

  function layerMatches() { return matchLayers(layerOptions(ledger.current().contacts), searchIn.value.replace(/^layer\s*/i, "")); }
  function renderLayers(): void {
    const keep = layerSel.value || settings.ledger().layer;
    const all = layerOptions(ledger.current().contacts);
    const q = searchIn.value.trim();
    const shown = /^(layer\s*)?\d+(-\d+)?$/i.test(q) ? layerMatches() : all;     // typing a number searches all observed layers
    clear(layerSel);
    layerSel.append(h("option", { value: "" }, "All layers"));
    for (const o of shown) layerSel.append(h("option", { value: o.key }, `${o.label} (${o.count})`));
    layerSel.value = [...layerSel.options].some((o) => o.value === keep) ? keep : "";
  }
  searchIn.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const first = layerMatches()[0];
    if (first && /^(layer\s*)?\d+(-\d+)?$/i.test(searchIn.value.trim())) { layerSel.value = first.key; saveView(); void render(); }
  });
  function shownMap(all: SweepContact[]): number { const sel = Number(mapSel.value); return sel > 0 ? sel : autoMap(all); }
  const zoneOf = (id: number): string => charts.find((c) => c.mapId === id)?.zone ?? `Map ${id}`;

  function renderMapOptions(all: SweepContact[]): void {
    const keep = mapSel.value;
    clear(mapSel);
    mapSel.append(h("option", { value: "0" }, "Auto"));
    for (const r of mapOptions(charts, all)) mapSel.append(h("option", { value: String(r.mapId) }, `${r.zone}${r.count ? ` (${r.count})` : ""}`));
    mapSel.value = [...mapSel.options].some((o) => o.value === keep) ? keep : String(settings.ledger().selectedMap);
    if (mapSel.value === "") mapSel.value = "0";
  }

  async function loadImage(zone: string): Promise<HTMLImageElement | null> {
    try {
      mapIndex ??= (await (await fetch("maps/index.json")).json()) as MapIndex;
      const file = imageFile(mapIndex, zone);
      if (!file) return null;
      const hit = images.get(file);
      if (hit) return hit;
      const img = new Image();
      await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error("map image")); img.src = `maps/${file}`; });
      images.set(file, img);
      return img;
    } catch { return null; }
  }

  async function render(): Promise<void> {
    const v: LedgerView = ledger.current();
    status.textContent = v.state === "ok" ? `Live — ${v.contacts.length} contacts, updated ${v.updatedAt ? age(now() - v.updatedAt) + " ago" : "never"}`
      : v.state === "idle" ? v.message : v.state === "authFailed" ? v.message : v.state === "connecting" ? "Connecting…" : `Problem — ${v.message}`;
    const all = v.contacts;
    renderMapOptions(all);
    renderLayers();
    const visible = filtered();
    const mapId = shownMap(all);
    const onMap = visible.filter((c) => c.mapId === mapId);
    const ctx = (canvas as HTMLCanvasElement).getContext("2d");
    if (ctx) {
      const img = await loadImage(zoneOf(mapId));
      draw(ctx as unknown as Ctx2D, onMap, view, { image: img, selected, labels: labels.checked, now: now(), staleMinutes: settings.ledger().staleMinutes });
    }
    clear(list);
    for (const c of group(visible)) {
      const li = h("li", { class: `c ${c.reaction}${c.guid === selected ? " sel" : ""}`, tabindex: "0" }, `${c.name} · ${zoneOf(c.mapId)} · ${age(now() - c.lastSeen)}`);
      li.addEventListener("click", () => { selected = c.guid; void render(); });
      list.append(li);
    }
  }

  canvas.addEventListener("mousemove", (e) => {
    const r = (canvas as HTMLCanvasElement).getBoundingClientRect();
    const sx = view.w / r.width, sy = view.h / r.height;
    const all = filtered();
    const hit = hitTest(all.filter((c) => c.mapId === shownMap(ledger.current().contacts)), (e.clientX - r.left) * sx, (e.clientY - r.top) * sy, view);
    tip.hidden = !hit;
    if (hit) {
      tip.textContent = `${hit.name} · ${hit.reaction}${now() - hit.lastSeen > settings.ledger().staleMinutes * 60_000 ? " (stale)" : ""} · ${hit.x.toFixed(1)}, ${hit.y.toFixed(1)} · ${hit.kind}`;
    }
  });
  canvas.addEventListener("mouseleave", () => { tip.hidden = true; });
  for (const el of [mapSel, layerSel, hideFriendly, labels, searchIn]) el.addEventListener("input", () => { saveView(); void render(); });
  rulesetSel.addEventListener("change", () => { saveView(); ledger.wake(); });
  const rotate = h("button", { type: "button", title: "Rotate the map" }, "↻");
  rotate.addEventListener("click", () => { view.orientation = ((view.orientation + 90) % 360) as View["orientation"]; saveView(); void render(); });

  pages.radar.append(h("div", { class: "toolbar" }, mapSel, layerSel, rulesetSel, searchIn, h("label", { class: "check" }, hideFriendly, "Hide friendly"), h("label", { class: "check" }, labels, "Names"), rotate),
    status, h("div", { class: "radar" }, canvas, tip), list);

  async function loadBounty(): Promise<void> {
    clear(bounty);
    try { for (const r of bountyRows(await ledger.bounty())) bounty.append(h("li", {}, `${r.name} — ${r.kills} kills`)); }
    catch (e) { bounty.append(h("li", { class: "bad" }, safeMessage(e))); }
  }
  pages.bounty.append(h("h2", {}, "Kill bounty"), bounty);

  const server = h("input", { type: "url", autocomplete: "off", spellcheck: "false", value: s0.serverUrl });
  const key = h("input", { type: "password", autocomplete: "off", spellcheck: "false", placeholder: s0.hasKey ? s0.keyMask : "paste view key" });
  const stale = h("input", { type: "number", min: "0", max: "120", value: s0.staleMinutes });
  const wow = h("input", { type: "text", id: "wow-folder", autocomplete: "off", spellcheck: "false", value: s0.wowDir, placeholder: "auto-detect" });
  const msg = h("p", { role: "status" });
  const gen = h("button", { type: "button" }, "Generate key");
  gen.addEventListener("click", async () => {
    if (!confirm("This revokes your current key and creates a new one. Continue?")) return;
    gen.disabled = true; say(msg, "Generating...", true);
    const r = await ledger.generateKey();
    gen.disabled = false; say(msg, r.ok ? "New key saved." : r.message, r.ok);
    if (r.ok) key.placeholder = settings.publicLedger().keyMask;
  });
  const save = h("button", { type: "button" }, "Save and connect");
  save.addEventListener("click", () => {
    const cur = settings.ledger();
    const r = settings.saveLedger({ ...cur, apiKey: key.value.trim() === "" ? null : key.value.trim(), serverUrl: server.value.trim(), staleMinutes: Number(stale.value), wowDir: wow.value.trim() });
    say(msg, r.ok ? "Saved." : r.message, r.ok);
    if (!r.ok) return;
    key.value = ""; key.placeholder = settings.publicLedger().keyMask;
    const c = ledger.connect();
    if (!c.ok) say(msg, c.message, false); else void ledger.charts().then((cs) => { charts = cs; void render(); }).catch(() => undefined);
  });
  const test = h("button", { type: "button" }, "Test connection");
  test.addEventListener("click", async () => { say(msg, "Checking...", true); const r = await ledger.testConnection(); say(msg, r.ok ? "Connected." : r.message, r.ok); });
  pages.settings.append(h("h2", {}, "Settings"), field("Server address", server), field("View key", key), field("Dim contacts older than (minutes, 0 = never)", stale), field("WoW folder", wow), h("div", { class: "buttons" }, save, test, gen), msg);

  function showTab(t: typeof tab): void {
    tab = t;
    for (const [k, p] of Object.entries(pages)) p.hidden = k !== t;
    for (const b of tabs.querySelectorAll("button")) b.setAttribute("aria-selected", String(b.dataset["tab"] === t));
    if (t === "bounty") void loadBounty();
  }
  for (const [id, label] of [["radar", "Radar"], ["bounty", "Bounty"], ["settings", "Settings"]] as const) {
    const b = h("button", { type: "button", role: "tab", "data-tab": id }, label);
    b.addEventListener("click", () => showTab(id));
    tabs.append(b);
  }

  const el = h("main", { class: "ledger" }, h("h1", {}, "Crimson Ledger"), tabs, pages.radar, pages.bounty, pages.settings);
  ledger.subscribe(() => { void render(); });
  showTab(tab);
  if (ledger.configured()) void ledger.charts().then((cs) => { charts = cs; void render(); }).catch(() => undefined);
  void render();
  // Redraw on show: no re-fetch, the poller never stopped.
  return { el, refresh: () => { void render(); }, onShow: () => { void render(); }, focusWowFolder: () => { showTab("settings"); wow.scrollIntoView?.(); wow.focus(); } };
}
