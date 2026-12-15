// Desktop window: the Go app's own pages (shell + Scout + Ledger, built by scripts/build-ui.mjs) with their bindings
// answered from the background window's controllers.
import type { CrimsonApi } from "./main-window";
import { installBindings, pushUpdates } from "./bridge/bindings";
import { OverwolfIo } from "../platform/overwolf-adapters";
import { installWindowDrag } from "./bridge/window-drag";

installWindowDrag();

interface ShellRuntime { push(id: string, channel: string, v: unknown): void; setStatus(id: string, s: string): void; boot(): Promise<void> }
const shell = (window as unknown as { __shell: ShellRuntime }).__shell;

const bg = overwolf.windows.getMainWindow();
const api = bg["crimson"] as CrimsonApi | undefined;
if (!api) {
  document.getElementById("content")?.append(document.createTextNode("The background window did not start. Restart the app."));
} else {
  const b = installBindings({
    api, view: api.view, io: new OverwolfIo(), baseUrl: location.href,
    clipboard: (t) => overwolf.utils.placeOnClipboard(t),
    fetchText: async (u) => (await fetch(u)).text(),
  });
  pushUpdates(api, (u) => shell.push("ledger", "update", u));
  // Status dots never stop: both apps stay current while hidden.
  const dots = (): void => { const s = b.statuses(); shell.setStatus("scout", s.scout); shell.setStatus("ledger", s.ledger); };
  void shell.boot().then(() => { dots(); setInterval(dots, 1000); });
}
