// Desktop window: left app bar + both apps mounted from the start. Talks to the background window's controllers.
import { buildLedgerPane } from "./ui/ledger-ui";
import { buildScoutPane } from "./ui/scout-ui";
import { mountShell, type AppId } from "./ui/shell-ui";
import type { CrimsonApi } from "./main-window";
import { mountBanner } from "./ui/banner";
import { MapsStore } from "../wow/maps-state";
import { locateWow } from "../wow/locate";
import { OverwolfIo } from "../platform/overwolf-adapters";

function boot(api: CrimsonApi): void {
  const scoutPane = buildScoutPane(api.scout, api.settings, Date.now);
  const ledgerPane = buildLedgerPane(api.ledger, api.settings, Date.now);
  const root = document.getElementById("app") as HTMLElement;
  const shell = mountShell(root, [
    { id: "scout", title: "Crimson Scout", icon: "scout", pane: scoutPane.el },
    { id: "ledger", title: "Crimson Ledger", icon: "ledger", pane: ledgerPane.el },
  ], api.settings.shell().lastApp, (id: AppId) => { api.settings.saveShell({ lastApp: id }); if (id === "ledger") ledgerPane.onShow(); });
  const maps = new MapsStore();
  mountBanner(document.getElementById("banner") as HTMLElement, maps, () => { shell.select("ledger"); ledgerPane.focusWowFolder(); });
  void locateWow(new OverwolfIo(), api.settings.ledger().wowDir).then((w) => maps.set(w ? { kind: "unknown" } : { kind: "wowNotFound" })); // builder not implemented yet: finding WoW only hides the banner
  // Status poll never stops: both apps stay current while hidden.
  const tick = (): void => {
    scoutPane.refresh();
    const s = api.scout.status();
    shell.setDot("scout", s.state === "error" ? "bad" : s.running ? "ok" : "off");
    const l = api.ledger.current();
    shell.setDot("ledger", l.state === "ok" ? "ok" : l.state === "idle" ? "off" : "bad");
  };
  setInterval(tick, 1000);
  tick();

  const drag = document.getElementById("drag");
  drag?.addEventListener("mousedown", () => overwolf.windows.getCurrentWindow((r) => { if (r.window) overwolf.windows.dragMove(r.window.id); }));
  document.getElementById("min")?.addEventListener("click", () => overwolf.windows.getCurrentWindow((r) => { if (r.window) overwolf.windows.minimize(r.window.id); }));
  document.getElementById("close")?.addEventListener("click", () => overwolf.windows.getCurrentWindow((r) => { if (r.window) overwolf.windows.close(r.window.id); }));
}

const bg = overwolf.windows.getMainWindow();
const api = bg["crimson"] as CrimsonApi | undefined;
if (api) boot(api);
else document.getElementById("app")?.append(document.createTextNode("The background window did not start. Restart the app."));
