// Finds the player's World of Warcraft install (docs/PLAN-maps.md section 3). Read-only; never writes in the WoW folder.
import type { IoPort } from "../platform/ports";

export const PRODUCTS = ["_forever_", "_retail_", "_classic_", "_classic_era_"] as const;

export const DEFAULT_WOW_DIRS: readonly string[] = [
  "C:\\Program Files (x86)\\World of Warcraft",
  "C:\\Program Files\\World of Warcraft",
  "D:\\Games\\World of Warcraft",
  "D:\\World of Warcraft",
  "E:\\Games\\World of Warcraft",
];

const join = (a: string, b: string): string => a.replace(/[\\/]+$/, "") + "\\" + b;

/** A folder is WoW when it has Data/data (CASC) and at least one product folder. Returns the products found. */
export async function validateWowDir(io: IoPort, dir: string): Promise<{ ok: boolean; products: string[]; reason: string }> {
  if (!dir.trim()) return { ok: false, products: [], reason: "No folder given." };
  if (!(await io.exists(join(join(dir, "Data"), "data")))) return { ok: false, products: [], reason: "That folder has no Data\\data (not a WoW install)." };
  const products: string[] = [];
  for (const p of PRODUCTS) if (await io.exists(join(dir, p))) products.push(p);
  return products.length ? { ok: true, products, reason: "" } : { ok: false, products, reason: "No game version folder (_retail_, _forever_ ...) inside." };
}

/** The configured folder first, then the default locations. */
export async function locateWow(io: IoPort, configured: string): Promise<{ dir: string; products: string[] } | null> {
  for (const d of [configured, ...DEFAULT_WOW_DIRS]) {
    if (!d) continue;
    const v = await validateWowDir(io, d);
    if (v.ok) return { dir: d, products: v.products };
  }
  return null;
}
