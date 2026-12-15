// Instanced competitive PvP (battlegrounds and arenas) is not part of the open-world picture: nothing seen there is recorded.
// MIRROR of internal/domain/pvpzones.go (evidence and sources are documented there); tests/pvp-zones.test.ts fails when they differ.
// Forever's "Ruins of Lordaeron" (instance 2999) is a dungeon, so neither that id nor that name is listed.

const INSTANCE_IDS = new Set<number>([30, 489, 529, 559, 562, 566, 572, 607, 617, 618, 628, 726, 727, 761, 968, 980, 998, 1105, 1134, 1504, 1505, 1552, 1672, 1681, 1803, 1825, 1911, 2107, 2167, 2177, 2373, 2509, 2547, 2563, 2656, 2759, 3005]);
const UIMAP_IDS = new Set<number>([91, 92, 93, 112, 128, 169, 206, 837, 844, 859, 907, 1459, 1460, 1461, 2162, 2345]);
const ZONE_NAMES = new Set<string>(["alterac valley", "warsong gulch", "arathi basin", "eye of the storm", "strand of the ancients", "isle of conquest", "twin peaks", "silvershard mines", "the battle for gilneas", "battle for gilneas", "temple of kotmogu", "deepwind gorge", "seething shore", "deephaul ravine", "nagrand arena", "blade's edge arena", "dalaran sewers", "dalaran arena", "the ring of valor", "ring of valor", "tol'viron arena", "the tiger's peak", "black rook hold arena", "ashamane's fall", "hook point", "mugambala", "the robodrome", "empyrean domain", "maldraxxus coliseum", "enigma crucible", "nokhudon proving grounds", "cage of carnage"]);

export const isInstancedPvPInstance = (id: number): boolean => INSTANCE_IDS.has(id);
export const isInstancedPvPMap = (uiMapId: number): boolean => UIMAP_IDS.has(uiMapId);
/** Continents: entering one ends a battleground or arena (mirror of domain.IsOpenWorldContinent). */
export const isOpenWorldContinent = (id: number): boolean => id === 0 || id === 1 || id === 530 || id === 571;
export const isInstancedPvPZone = (name: string): boolean => ZONE_NAMES.has(name.trim().toLowerCase());
export const PVP_TABLES = { instanceIds: [...INSTANCE_IDS], uiMapIds: [...UIMAP_IDS], zoneNames: [...ZONE_NAMES] };

/** The instance (map) id in a Creature/Vehicle GUID: 0 in the open world, the map id inside an instance; null for other GUIDs. */
export function instanceIdOf(guid: string): number | null {
  if (!guid.startsWith("Creature-") && !guid.startsWith("Vehicle-")) return null;
  const p = guid.split("-");
  if (p.length < 7 || !/^\d+$/.test(p[3] ?? "")) return null;
  return Number(p[3]);
}
