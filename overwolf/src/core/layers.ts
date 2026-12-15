// Layer detection from creature GUIDs (docs/PLAN-layers.md).
// Creature-0-<serverId>-<instanceId>-<zoneUid>-<npcId>-<spawnUid>: instanceId is 0 in the open world; zoneUid differs
// between layered copies of a zone. Key = "<serverId>-<zoneUid>". Instances report no layer ("").
import type { LogEvent, Unit } from "./parser";
import { isMine } from "./units";

const CONFIRM_WINDOW_MS = 5_000;
/** How long a layer is posted under after it was last detected; seeing it again restarts the time. */
export const LAYER_LIFETIME_MS = 30 * 60_000;

export function layerKeyOf(guid: string): string | null | "" {
  if (!guid.startsWith("Creature-") && !guid.startsWith("Vehicle-")) return null;
  const p = guid.split("-");
  const [, , server, instance, zoneUid] = p;
  if (!server || !zoneUid || !/^\d+$/.test(server) || !/^\d+$/.test(zoneUid) || !/^\d+$/.test(instance ?? "x")) return null;
  return instance === "0" ? `${server}-${zoneUid}` : "";           // instance maps: no layer
}

export class LayerDetector {
  private current = "";
  private cand = ""; private candAt = 0; private candSeen = 0;

  private confirmedAt = 0;   // log time the current layer was last detected
  private now = 0;           // newest event time seen: the log clock, so expiry needs no timer
  private zone = "";         // name from the last ZONE_CHANGE

  /** The layer to post under: "" while unknown, after a zone change, and once 30 minutes passed since it was last seen. */
  get layer(): string {
    return this.current === "" || this.now - this.confirmedAt > LAYER_LIFETIME_MS ? "" : this.current;
  }

  /** A different zone forgets the layer. The log repeats ZONE_CHANGE for the current zone; the first of a log only records it (the header or context replay supplies it at start). */
  private zoneChange(zone: string): void {
    if (zone === "" || zone === this.zone) return;
    if (this.zone !== "") { this.current = ""; this.cand = ""; this.candSeen = 0; }
    this.zone = zone;
  }

  /** Feed one event; returns the new layer key when it changed (confirmed twice within 5 s), else null. */
  apply(ev: LogEvent): string | null {
    if (ev.time > this.now) this.now = ev.time;
    if (this.current !== "" && this.now - this.confirmedAt > LAYER_LIFETIME_MS) {
      this.current = ""; this.cand = ""; this.candSeen = 0;   // no longer trusted: the usual two sightings must confirm it again
    }
    if (ev.type === "ZONE_CHANGE") { this.zoneChange(ev.zone); return null; }
    const pair: [Unit, Unit] = [ev.src, ev.dst];
    const involvesMe = pair.some((u) => isMine(u.flags));
    if (!involvesMe) return null;
    for (const u of pair) {
      if (isMine(u.flags)) continue;
      const k = layerKeyOf(u.guid);
      if (k === null) continue;
      if (k === this.current) { this.cand = ""; this.confirmedAt = Math.max(this.confirmedAt, ev.time); return null; }
      if (k === this.cand && ev.time - this.candAt <= CONFIRM_WINDOW_MS) {
        if (++this.candSeen >= 2) { this.current = k; this.cand = ""; this.confirmedAt = Math.max(this.confirmedAt, ev.time); return k; }
      } else { this.cand = k; this.candAt = ev.time; this.candSeen = 1; }
      return null;
    }
    return null;
  }
}
