// Unit flags, GUID kinds and realm-suffix naming. Mirrors internal/logparse/parser/units.go.

export type ReactionKind = "unknown" | "friendly" | "neutral" | "hostile";

export const isMine = (flags: number): boolean => (flags & 0x1) !== 0;

export function reactionOf(flags: number): ReactionKind {
  if ((flags & 0x11) !== 0) return "friendly";
  if ((flags & 0x40) !== 0) return "hostile";
  if ((flags & 0x20) !== 0) return "neutral";
  return "unknown";
}

export type GuidKind = "other" | "player" | "npc" | "pet";

export function kindOf(guid: string): GuidKind {
  if (guid.startsWith("Player-")) return "player";
  if (guid.startsWith("Creature-") || guid.startsWith("Vehicle-")) return "npc";
  if (guid.startsWith("Pet-")) return "pet";
  return "other";
}

const MIN_NAMES_FOR_SUFFIX = 6;

/** Turns "First-Last-PvP-US" into "First Last". The realm suffix is configured or detected once enough names share it. */
export class Namer {
  private suffix = "";
  private locked = false;
  private seen = new Set<string>();
  private names: string[] = [];

  constructor(realmSuffix = "") {
    if (realmSuffix !== "") {
      this.suffix = realmSuffix.startsWith("-") ? realmSuffix : "-" + realmSuffix;
      this.locked = true;
    }
  }

  observe(raw: string): void {
    if (this.locked || raw === "" || this.seen.has(raw)) return;
    this.seen.add(raw);
    this.names.push(raw);
    if (this.names.length < MIN_NAMES_FOR_SUFFIX) return;
    const s = commonSuffix(this.names);
    if (s !== "") {
      this.suffix = s; this.locked = true; this.names = []; this.seen = new Set();
    }
  }

  get realmSuffix(): string { return this.suffix; }

  display(raw: string): string {
    if (this.suffix !== "" && raw.endsWith(this.suffix)) raw = raw.slice(0, raw.length - this.suffix.length);
    return raw.replaceAll("-", " ");
  }
}

/** Longest run of trailing '-' tokens shared by all names, always leaving one token as the name. */
export function commonSuffix(names: string[]): string {
  if (names.length === 0) return "";
  const lists = names.map((n) => n.split("-"));
  const shortest = Math.min(...lists.map((l) => l.length));
  const first = lists[0] ?? [];
  let best: string[] = [];
  for (let k = 1; k < shortest; k++) {
    const tail = first.slice(first.length - k);
    if (!lists.every((l) => l.slice(l.length - k).join("-") === tail.join("-"))) break;
    best = tail;
  }
  return best.length === 0 ? "" : "-" + best.join("-");
}
