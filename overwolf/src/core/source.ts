// The upload "source" label is derived from the combat log (docs/PLAN-source-name.md); users no longer type it.
import { truncateRunes } from "./types";

export const SOURCE_MAX = 32;

/** Letters, digits, . _ - only; accents folded; runs of other characters become one "_". Never "" and never "."/"..". */
export function sanitizeSource(s: string): string {
  const folded = s.normalize("NFD").replace(/\p{Mn}/gu, "");
  const clean = folded.replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/_+/g, "_").replace(/^[_.-]+|[_.-]+$/g, "");
  return truncateRunes(clean, SOURCE_MAX);
}

/** "Ann-Realm-PvP-US" + "-Realm-PvP-US" -> "Ann-Realm". Falls back to scout-<6 hex of installId> until the owner is seen. */
export function deriveSource(ownerRaw: string, realmSuffix: string, installId: string): string {
  if (ownerRaw !== "") {
    const suffix = realmSuffix !== "" && ownerRaw.endsWith(realmSuffix) ? realmSuffix : "";
    const name = (suffix ? ownerRaw.slice(0, -suffix.length) : ownerRaw).split("-")[0] ?? "";
    const realm = suffix.split("-").filter(Boolean)[0] ?? "";
    const s = sanitizeSource(realm ? `${name}-${realm}` : name);
    if (s !== "") return s;
  }
  return fallbackSource(installId);
}

export function fallbackSource(installId: string): string {
  const hex = installId.replace(/[^0-9a-fA-F]/g, "").toLowerCase().padEnd(6, "0").slice(0, 6);
  return `scout-${hex}`;
}
