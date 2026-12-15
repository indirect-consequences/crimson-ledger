// Drag the window by the Ledger's top bar (title, map/layer/filters/settings row), anywhere except its controls.
// The bar lives inside the Ledger's shadow root, so the press is inspected through composedPath().
const CONTROLS = "button, select, input, textarea, a, option";

export function isHeaderDragPress(path: EventTarget[]): boolean {
  let inHeader = false;
  for (const t of path) {
    if (!(t instanceof Element)) continue;
    if (t.matches(CONTROLS)) return false;
    if (t.localName === "header") inHeader = true;
  }
  return inHeader;
}

export function installWindowDrag(doc: Document = document): void {
  let id = "";
  overwolf.windows.getCurrentWindow((r) => { if (r.success && r.window) id = r.window.id; });
  doc.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || !id || !isHeaderDragPress(e.composedPath())) return;
    e.preventDefault();
    overwolf.windows.dragMove(id);
  });
}
