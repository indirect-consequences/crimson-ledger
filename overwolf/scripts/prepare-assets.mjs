// Generates the Overwolf icons from the repo's art and copies the zone maps from the viewer (single source of truth).
// Run by `npm run build` via prebuild. Needs Python + Pillow only when icons are missing (they are committed).
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const maps = resolve(root, "..", "viewer", "maps");
const out = join(root, "public", "maps");
if (!existsSync(maps)) throw new Error(`zone maps not found at ${maps}`);
mkdirSync(out, { recursive: true });
let n = 0;
for (const f of readdirSync(maps)) {
  if (f.endsWith(".webp") || f === "index.json") { cpSync(join(maps, f), join(out, f)); n++; }
}
console.log(`prepare-assets: copied ${n} map files`);
for (const need of ["icons/IconMouseOver.png", "icons/IconMouseNormal.png", "icons/desktop-icon.ico"]) {
  if (!existsSync(join(root, "public", need))) throw new Error(`missing public/${need}; run scripts/make-icons.py`);
}
