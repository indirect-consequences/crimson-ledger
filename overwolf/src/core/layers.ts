// Layer detection from creature GUIDs (docs/PLAN-layers.md).
// Creature-0-<serverId>-<instanceId>-<zoneUid>-<npcId>-<spawnUid>: instanceId is 0 in the open world; zoneUid differs
// between layered copies of a zone. Key = "<serverId>-<zoneUid>". Instances report no layer ("").
import type { LogEvent, Unit } from "./parser";
import { isMine } from "./units";

const CONFIRM_WINDOW_MS = 5_000;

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

  get layer(): string { return this.current; }

  /** Feed one event; returns the new layer key when it changed (confirmed twice within 5 s), else null. */
  apply(ev: LogEvent): string | null {
    const pair: [Unit, Unit] = [ev.src, ev.dst];
    const involvesMe = pair.some((u) => isMine(u.flags));
    if (!involvesMe) return null;
    for (const u of pair) {
      if (isMine(u.flags)) continue;
      const k = layerKeyOf(u.guid);
      if (k === null) continue;
      if (k === this.current) { this.cand = ""; return null; }
      if (k === this.cand && ev.time - this.candAt <= CONFIRM_WINDOW_MS) {
        if (++this.candSeen >= 2) { this.current = k; this.cand = ""; return k; }
      } else { this.cand = k; this.candAt = ev.time; this.candSeen = 1; }
      return null;
    }
    return null;
  }
}
