// Real-shaped combat log lines shared with internal/logparse/parser/parser_test.go (same bytes, same expectations).
export const SWING = `11/10/2026 15:11:47.075-6  SWING_DAMAGE,Player-1-0000AAAA,"Alpha-Realm-PvP-US",0x518,0x80000000,Creature-0-6835-0-11-1397-0000F38640,"Boar",0xa28,0x80000000,Player-1-0000AAAA,0000000000000000,56,147,90,0,171,0,0,0,3,35,105,0,-5370.61,-224.12,1426,1.8470,12,6,11,-1,1,0,0,0,nil,1,nil`;
export const SPELL = `11/10/2026 15:11:43.678-6  SPELL_DAMAGE,Creature-0-6835-0-11-1397-0001738601,"Seer",0xa48,0x80000000,Player-1-0000AAAA,"Alpha-Realm-PvP-US",0x518,0x80000000,9532,"Lightning Bolt",0x8,Player-1-0000AAAA,0000000000000000,83,147,90,0,171,0,0,0,3,105,105,0,-5367.97,-236.31,1426,1.7056,0,32,32,-1,8,0,0,0,nil,nil,nil,ST`;
export const CAST = `11/10/2026 18:14:19.603-6  SPELL_CAST_SUCCESS,Player-1-0000BBBB,"Beta-Realm-PvP-US",0x511,0x80000000,0000000000000000,nil,0x80000000,0x80000000,2963,"Bolt",0x1,Player-1-0000BBBB,0000000000000000,67,67,20,0,47,0,0,0,0,184,184,0,-8812.84,652.15,1453,0.6938,0`;
export const START = `11/10/2026 18:14:19.604-6  SPELL_CAST_START,Player-1-0000CCCC,"Gamma-Realm-PvP-US",0x518,0x80000000,0000000000000000,nil,0x80000000,0x80000000,3839,"Bolt",0x1`;
export const ZONE = `11/10/2026 15:10:53.403-6  ZONE_CHANGE,0,"Dun Morogh",0`;
export const MAP_DUN = `11/10/2026 15:10:53.403-6  MAP_CHANGE,1426,"Dun Morogh",-3877.083252,-7160.416504,1802.083252,-3122.916504`;
export const MAP_TN = `11/10/2026 16:00:51.964-6  MAP_CHANGE,1441,"Thousand Needles",-3966.666504,-6899.999512,-433.333313,-4833.333008`;

/** Builds a combat line with an advanced block for `who` at world (x, y) on `mapId`, with explicit flags. */
export function advLine(o: { ts?: string; type?: string; src: string; srcName: string; srcFlags: string; dst?: string; dstName?: string; dstFlags?: string; infoGuid?: string; x: number; y: number; mapId: number; prefix?: string }): string {
  const ts = o.ts ?? "11/10/2026 15:11:47.000-6";
  const type = o.type ?? "SPELL_CAST_SUCCESS";
  const prefix = o.prefix ?? `1,"Bolt",0x1`;
  const info = `${o.infoGuid ?? o.src},0000000000000000,67,67,20,0,47,0,0,0,0,184,184,0,${o.x},${o.y},${o.mapId},0.5,60`;
  return `${ts}  ${type},${o.src},"${o.srcName}",${o.srcFlags},0x80000000,${o.dst ?? "0000000000000000"},${o.dstName ? `"${o.dstName}"` : "nil"},${o.dstFlags ?? "0x80000000"},0x80000000,${prefix},${info}`;
}
