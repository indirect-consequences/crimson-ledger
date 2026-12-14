import type { Ruleset } from "./types";

export const DEFAULT_RULESET: Ruleset = "pvp";

export const RULESET_INFO: ReadonlyArray<{ id: Ruleset; name: string }> = [
  { id: "normal", name: "Normal" }, { id: "pvp", name: "PvP" }, { id: "rp", name: "RP" }, { id: "rppvp", name: "RP-PvP" },
];

export function parseRuleset(s: string): Ruleset | null {
  switch (s.trim().toLowerCase()) {
    case "normal": return "normal";
    case "pvp": return "pvp";
    case "rp": return "rp";
    case "rppvp": case "rp-pvp": case "rp_pvp": case "rp pvp": return "rppvp";
    default: return null;
  }
}

/** Find the realm token in "First-Last-PvP-US". Only the trailing three '-' parts after the first are considered. */
export function detectFromRawName(raw: string): Ruleset | null {
  const parts = raw.split("-");
  const lo = Math.max(1, parts.length - 3);
  for (let i = parts.length - 1; i >= lo; i--) {
    const cur = parts[i] ?? "";
    const prev = parts[i - 1] ?? "";
    if (i - 1 >= 1 && cur.toLowerCase() === "pvp" && prev.toLowerCase() === "rp") return "rppvp";
    const id = parseRuleset(cur);
    if (id) return id;
  }
  return null;
}
