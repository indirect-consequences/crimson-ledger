// Zone images bundled in the OPK (copied from ../viewer/maps at build time, see scripts/copy-maps.mjs).
import { zoneKey } from "./model";

export interface MapIndex { zones: Record<string, { name: string; file: string; w: number; h: number }> }

/** index.json lists .png names; the bundle ships the .webp sibling. File names must be plain (no traversal). */
export function imageFile(index: MapIndex, zone: string): string | undefined {
  const z = index.zones[zoneKey(zone)];
  if (!z) return undefined;
  const base = z.file.split(/[\\/]/).pop() ?? "";
  if (base === "" || base !== z.file) return undefined;
  return base.replace(/\.png$/i, ".webp");
}

/** Small LRU of decoded images, keyed by file name. */
export class ImageCache<T> {
  private m = new Map<string, T>();
  constructor(private max = 8) {}
  get(k: string): T | undefined { const v = this.m.get(k); if (v !== undefined) { this.m.delete(k); this.m.set(k, v); } return v; }
  set(k: string, v: T): void { this.m.delete(k); this.m.set(k, v); if (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string); }
  get size(): number { return this.m.size; }
}
