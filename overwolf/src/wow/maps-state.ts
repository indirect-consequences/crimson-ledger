// State behind the top banner. The builder itself is a later milestone (docs/PLAN-maps.md M2/M3).
export type MapsState =
  | { kind: "unknown" }
  | { kind: "building"; done: number; total: number; zone: string }
  | { kind: "ready" }
  | { kind: "wowNotFound" }
  | { kind: "failed"; reason: string };

export class MapsStore {
  private s: MapsState = { kind: "unknown" };
  private ls = new Set<(s: MapsState) => void>();
  get state(): MapsState { return this.s; }
  set(s: MapsState): void { this.s = s; for (const l of this.ls) l(s); }
  subscribe(cb: (s: MapsState) => void): () => void { this.ls.add(cb); return () => { this.ls.delete(cb); }; }
}
