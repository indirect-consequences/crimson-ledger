// Finds PvP kills in an event stream. Mirrors internal/logparse/kills. Memory is bounded.
import type { LogEvent } from "./parser";
import { kindOf } from "./units";
import type { Kill } from "./types";

const KILLING_BLOW_WINDOW_MS = 5_000;
const DUPLICATE_WINDOW_MS = 3_000;
export const MAX_REMEMBERED = 4096;

const isPlayer = (g: string): boolean => kindOf(g) === "player";

export class KillDetector {
  private owners = new Map<string, string>();
  private hits = new Map<string, { at: number; killer: string }>();
  private deaths = new Map<string, number>();
  private mapId = 0;

  apply(ev: LogEvent): Kill | null {
    this.learn(ev);
    if (ev.type === "UNIT_DIED") {
      if (ev.unconscious || !isPlayer(ev.dst.guid)) return null;
      const h = this.hits.get(ev.dst.guid);
      if (!h || ev.time - h.at > KILLING_BLOW_WINDOW_MS) return null;
      return this.finish(ev, h.killer, ev.dst.guid);
    }
    if (ev.type === "PARTY_KILL" || ev.type === "SPELL_INSTAKILL") {
      if (!isPlayer(ev.dst.guid)) return null;
      return this.finish(ev, this.creditOf(ev.src.guid), ev.dst.guid);
    }
    if (ev.isDamage) this.recordHit(ev);
    return null;
  }

  private learn(ev: LogEvent): void {
    if (ev.info?.hasPos) this.mapId = ev.info.mapId;
    if (ev.info && ev.info.owner !== "" && !isPlayer(ev.info.guid)) this.setOwner(ev.info.guid, ev.info.owner);
    if (ev.type === "SPELL_SUMMON" && isPlayer(ev.src.guid) && ev.dst.guid !== "") this.setOwner(ev.dst.guid, ev.src.guid);
  }

  private setOwner(pet: string, owner: string): void {
    if (this.owners.size >= MAX_REMEMBERED) this.owners = new Map();
    this.owners.set(pet, owner);
  }

  private recordHit(ev: LogEvent): void {
    if (!isPlayer(ev.dst.guid)) return;
    const killer = this.creditOf(ev.src.guid);
    if (killer === "" || killer === ev.dst.guid) return;
    if (this.hits.size >= MAX_REMEMBERED) this.hits = new Map();
    this.hits.set(ev.dst.guid, { at: ev.time, killer });
  }

  private creditOf(guid: string): string { return isPlayer(guid) ? guid : (this.owners.get(guid) ?? ""); }

  private finish(ev: LogEvent, killer: string, victim: string): Kill | null {
    if (killer === "" || killer === victim || this.mapId <= 0) return null;
    const last = this.deaths.get(victim);
    if (last !== undefined && ev.time - last < DUPLICATE_WINDOW_MS) return null;
    if (this.deaths.size >= MAX_REMEMBERED) this.deaths = new Map();
    this.deaths.set(victim, ev.time);
    this.hits.delete(victim);
    return { t: ev.time, killer, victim, mapId: this.mapId };
  }
}
