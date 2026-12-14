import type { MapsState, MapsStore } from "../../wow/maps-state";
import { clear, h } from "./dom";

export const WOW_FOLDER_HASH = "#settings/wow-folder";
export const NOT_FOUND_BEFORE = "World of Warcraft was not found in its default location. Please go to ";
export const LINK_TEXT = "Settings > WoW folder";

/** Top-of-app alert. The bracketed text is a real, focusable link; clicking it calls onGoToSetting. */
export function mountBanner(host: HTMLElement, store: MapsStore, onGoToSetting: () => void): void {
  const render = (s: MapsState): void => {
    clear(host);
    host.hidden = s.kind === "unknown" || s.kind === "ready";
    if (host.hidden) return;
    host.setAttribute("role", "alert");
    host.className = `banner ${s.kind === "building" ? "info" : "error"}`;
    if (s.kind === "wowNotFound") {
      const a = h("a", { href: WOW_FOLDER_HASH }, LINK_TEXT);
      a.addEventListener("click", (e) => { e.preventDefault(); onGoToSetting(); });
      host.append(NOT_FOUND_BEFORE, a, ".");
    } else if (s.kind === "building") host.append(`Building maps from your WoW files: ${s.done} of ${s.total} (${s.zone})`);
    else if (s.kind === "failed") host.append(`Could not build the maps: ${s.reason}`);
  };
  store.subscribe(render);
  render(store.state);
}
