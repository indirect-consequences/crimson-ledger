// The left app bar and the two always-mounted app panes. Switching only toggles `hidden`: nothing reloads, nothing pauses.
import { h } from "./dom";

export type AppId = "scout" | "ledger";
export interface AppDef { id: AppId; title: string; icon: string; pane: HTMLElement }

const SVG_NS = "http://www.w3.org/2000/svg";
function icon(path: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("width", "22"); svg.setAttribute("height", "22"); svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(SVG_NS, "path");
  p.setAttribute("d", path); p.setAttribute("fill", "none"); p.setAttribute("stroke", "currentColor");
  p.setAttribute("stroke-width", "2"); p.setAttribute("stroke-linecap", "round"); p.setAttribute("stroke-linejoin", "round");
  svg.append(p);
  return svg;
}
export const ICONS = {
  scout: "M12 3v4M12 17v4M3 12h4M17 12h4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
  ledger: "M4 5h16v14H4zM4 10h16M9 5v14",
} as const;

export interface Shell { select(id: AppId): void; selected(): AppId; setDot(id: AppId, kind: "ok" | "warn" | "bad" | "off"): void }

export function mountShell(root: HTMLElement, apps: AppDef[], initial: AppId, onChange: (id: AppId) => void): Shell {
  const bar = h("div", { class: "appbar", role: "tablist", "aria-orientation": "vertical", "aria-label": "Apps" });
  const content = h("div", { class: "content" });
  const tiles = new Map<AppId, HTMLButtonElement>();
  const dots = new Map<AppId, HTMLSpanElement>();
  let current: AppId = apps.some((a) => a.id === initial) ? initial : (apps[0]?.id as AppId);

  for (const a of apps) {
    const dot = h("span", { class: "dot off" });
    const tile = h("button", { class: "tile", type: "button", role: "tab", id: `tab-${a.id}`, "aria-controls": `pane-${a.id}`, title: a.title, "aria-label": a.title });
    tile.append(icon(a.id === "scout" ? ICONS.scout : ICONS.ledger), dot);
    tile.addEventListener("click", () => select(a.id));
    tiles.set(a.id, tile); dots.set(a.id, dot);
    bar.append(tile);
    a.pane.id = `pane-${a.id}`; a.pane.setAttribute("role", "tabpanel"); a.pane.setAttribute("aria-labelledby", `tab-${a.id}`);
    content.append(a.pane);                                   // every app is mounted from the start
  }

  bar.addEventListener("keydown", (e) => {
    const ids = apps.map((a) => a.id);
    const i = ids.indexOf(current);
    const next = e.key === "ArrowDown" ? (i + 1) % ids.length : e.key === "ArrowUp" ? (i - 1 + ids.length) % ids.length
      : e.key === "Home" ? 0 : e.key === "End" ? ids.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    select(ids[next] as AppId); tiles.get(current)?.focus();
  });

  function select(id: AppId): void {
    if (!apps.some((a) => a.id === id)) return;
    current = id;
    for (const a of apps) {
      const on = a.id === id;
      a.pane.hidden = !on;
      const t = tiles.get(a.id) as HTMLButtonElement;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;                               // roving tabindex
      t.classList.toggle("selected", on);
    }
    onChange(id);
  }

  root.append(bar, content);
  select(current);
  return {
    select, selected: () => current,
    setDot: (id, kind) => { const d = dots.get(id); if (d) d.className = `dot ${kind}`; },
  };
}
