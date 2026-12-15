// Applies events to a tracker and a kill detector and cuts the result into server-sized pings.
import type { LogEvent } from "./parser";
import { KillDetector } from "./kills";
import { Tracker } from "./tracker";
import { LayerDetector } from "./layers";
import { instanceIdOf, isInstancedPvPInstance, isInstancedPvPZone, isOpenWorldContinent } from "./pvpzones";
import { deriveSource } from "./source";
import { detectFromRawName, parseRuleset } from "./ruleset";
import { LIMITS, type Chart, type Kill, type Ping, type Ruleset } from "./types";

export interface BatcherOptions {
  /** Fixed label (tests) or omitted: derived from the log owner (docs/PLAN-source-name.md). */
  source?: string;
  installId?: string;
  ruleset: string;                 // "auto" or a ruleset name
  maxContacts?: number;            // per ping, 1..200
  randomBytes: (n: number) => Uint8Array; // injected (crypto.getRandomValues in production)
}

export class Batcher {
  private fixed: Ruleset | null;
  private detected: Ruleset = "pvp";
  private maxContacts: number;
  private tr = new Tracker();
  private kd = new KillDetector();
  private ld = new LayerDetector();
  private pending: Kill[] = [];
  private pvp = false;   // the log owner is in a battleground or an arena: nothing seen there is recorded
  private sent = 0;

  constructor(private o: BatcherOptions) {
    const mc = o.maxContacts ?? LIMITS.maxContacts;
    this.maxContacts = mc <= 0 || mc > LIMITS.maxContacts ? LIMITS.maxContacts : mc;
    this.fixed = parseRuleset(o.ruleset);
  }

  get contactsSent(): number { return this.sent; }
  get tracker(): Tracker { return this.tr; }
  get layer(): string { return this.ld.layer; }
  get source(): string { return this.o.source ?? deriveSource(this.tr.owner, this.tr.realm, this.o.installId ?? ""); }

  apply(ev: LogEvent): void {
    this.trackPvP(ev);
    if (this.pvp && ev.type !== "ZONE_CHANGE" && ev.type !== "MAP_CHANGE") return;
    this.tr.apply(ev);
    this.ld.apply(ev);
    const k = this.kd.apply(ev);
    if (k && this.pending.length < LIMITS.maxKills * 4) this.pending.push(k);
    if (this.fixed === null) {
      for (const raw of [ev.src.name, ev.dst.name]) {
        if (raw === "") continue;
        const id = detectFromRawName(raw);
        if (id) this.detected = id;
      }
    }
  }

  /**
   * Keeps `pvp`. On: a ZONE_CHANGE to a listed battleground/arena (id or name), or a Creature/Vehicle GUID whose instance field is
   * a listed id (the client does not always log a ZONE_CHANGE for an instance, and a log may start inside one). Off: only a
   * continent ZONE_CHANGE or an open-world creature (instance field 0), so a sub-zone line inside a battleground changes nothing.
   */
  private trackPvP(ev: LogEvent): void {
    if (ev.type === "ZONE_CHANGE") {
      if (isInstancedPvPInstance(ev.zoneId) || isInstancedPvPZone(ev.zone)) this.pvp = true;
      else if (isOpenWorldContinent(ev.zoneId)) this.pvp = false;
      return;
    }
    for (const g of [ev.src.guid, ev.dst.guid]) {
      const id = instanceIdOf(g);
      if (id === null) continue;
      if (id === 0) this.pvp = false;
      else if (isInstancedPvPInstance(id)) this.pvp = true;
    }
  }

  /** Pings to send now: none when nothing changed, several when more than maxContacts changed. Kills ride first. */
  flush(now: number): Ping[] {
    let contacts = this.tr.flush(now);
    if (contacts.length === 0 && this.pending.length === 0) return [];
    const out: Ping[] = [];
    while (contacts.length > 0 || this.pending.length > 0) {
      const n = Math.min(contacts.length, this.maxContacts);
      const kills = this.pending.splice(0, Math.min(this.pending.length, LIMITS.maxKills));
      const ping: Ping = {
        batchId: uuidV4(this.o.randomBytes(16)), source: this.source, ruleset: this.fixed ?? this.detected,
        sentAt: now, contacts: contacts.slice(0, n), charts: [], kills,
      };
      contacts = contacts.slice(n);
      const layer = this.ld.layer;
      if (layer !== "") {
        ping.layer = layer;
        for (const c of ping.contacts) c.fixes = c.fixes.map((f) => ({ ...f, layer }));
        for (const k of ping.kills) k.layer = layer;
      }
      ping.charts = this.chartsFor(ping);
      this.sent += n;
      out.push(ping);
    }
    return out;
  }

  private chartsFor(p: Ping): Chart[] {
    const ids = new Set<number>();
    for (const c of p.contacts) for (const f of c.fixes) ids.add(f.mapId);
    for (const k of p.kills) ids.add(k.mapId);
    return this.tr.charts(ids).slice(0, LIMITS.maxCharts);
  }
}

export function uuidV4(b: Uint8Array): string {
  if (b.length < 16) throw new Error("need 16 random bytes");
  const a = Uint8Array.from(b.slice(0, 16));
  a[6] = ((a[6] as number) & 0x0f) | 0x40;
  a[8] = ((a[8] as number) & 0x3f) | 0x80;
  const h = Array.from(a, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
