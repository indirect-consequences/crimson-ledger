package domain

import "strings"

// Instanced competitive PvP (battlegrounds and arenas) is not part of the open-world picture this service shows:
// those positions must never be stored. Three independent identifiers are used, each from a source that was checked:
//
//   - the instance (map) id: the first field of ZONE_CHANGE and the instance field of Creature/Vehicle GUIDs.
//     Checked against the user's own Forever logs (continents 0 and 1, dungeons such as 34, 429, 3065 appear in both places)
//     and against Forever's own tables (QuestieDB instanceIdToAreaId, DBC 1.60.1: 30 Alterac Valley, 489 Warsong Gulch,
//     529 Arathi Basin; 3005 Battle for Gilneas) and the Warcraft wiki InstanceID table (Battleground and Arena types).
//   - the UiMap id carried by every fix: 1459/1460/1461 are Forever's Alterac Valley, Warsong Gulch and Arathi Basin
//     (QuestieDB uiMapIdToAreaId); the others are verbatim rows of the Warcraft wiki UiMapID table.
//   - the zone name of a chart (MAP_CHANGE name) as a fallback for maps whose ids are not known here.
//
// Forever reuses the name "Ruins of Lordaeron" for a dungeon (instance 2999), so that name and 2999 are NOT listed.
// Wintergrasp is open world in Wrath and is not listed either.

// pvpInstanceIDs are instance (map) ids of battlegrounds and arenas.
var pvpInstanceIDs = map[int]string{
	30: "Alterac Valley", 489: "Warsong Gulch", 529: "Arathi Basin", 566: "Eye of the Storm", 607: "Strand of the Ancients",
	628: "Isle of Conquest", 726: "Twin Peaks", 727: "Silvershard Mines", 761: "The Battle for Gilneas", 968: "Rated Eye of the Storm",
	998: "Temple of Kotmogu", 1105: "Deepwind Gorge", 1681: "Arathi Basin Winter", 1803: "Seething Shore", 2107: "Arathi Basin",
	2177: "Arathi Basin Comp Stomp", 2656: "Deephaul Ravine", 3005: "Battle for Gilneas (Forever)",
	559: "Nagrand Arena", 562: "Blade's Edge Arena", 572: "Ruins of Lordaeron (arena)", 617: "Dalaran Sewers", 618: "The Ring of Valor",
	980: "Tol'Viron Arena", 1134: "The Tiger's Peak", 1504: "Black Rook Hold Arena", 1505: "Nagrand Arena", 1552: "Ashamane's Fall",
	1672: "Blade's Edge Arena", 1825: "Hook Point", 1911: "Mugambala", 2167: "The Robodrome", 2373: "Empyrean Domain",
	2509: "Maldraxxus Coliseum", 2547: "Enigma Crucible", 2563: "Nokhudon Proving Grounds", 2759: "Cage of Carnage",
}

// pvpUIMapIDs are the UiMap ids (the mapId of a fix) of battleground maps.
var pvpUIMapIDs = map[int]string{
	1459: "Alterac Valley", 1460: "Warsong Gulch", 1461: "Arathi Basin", // Forever
	91: "Alterac Valley", 92: "Warsong Gulch", 93: "Arathi Basin", 112: "Eye of the Storm", 128: "Strand of the Ancients",
	169: "Isle of Conquest", 206: "Twin Peaks", 837: "Arathi Basin", 844: "Arathi Basin", 859: "Warsong Gulch",
	907: "Seething Shore", 2162: "Alterac Valley", 2345: "Deephaul Ravine",
}

// pvpZoneNames are chart zone names (lower case) of battlegrounds and arenas.
var pvpZoneNames = map[string]bool{
	"alterac valley": true, "warsong gulch": true, "arathi basin": true, "eye of the storm": true, "strand of the ancients": true,
	"isle of conquest": true, "twin peaks": true, "silvershard mines": true, "the battle for gilneas": true, "battle for gilneas": true,
	"temple of kotmogu": true, "deepwind gorge": true, "seething shore": true, "deephaul ravine": true,
	"nagrand arena": true, "blade's edge arena": true, "dalaran sewers": true, "dalaran arena": true, "the ring of valor": true,
	"ring of valor": true, "tol'viron arena": true, "the tiger's peak": true, "black rook hold arena": true, "ashamane's fall": true,
	"hook point": true, "mugambala": true, "the robodrome": true, "empyrean domain": true, "maldraxxus coliseum": true,
	"enigma crucible": true, "nokhudon proving grounds": true, "cage of carnage": true,
}

// IsInstancedPvPInstance reports whether an instance (map) id is a battleground or an arena.
func IsInstancedPvPInstance(id int) bool { _, ok := pvpInstanceIDs[id]; return ok }

// IsInstancedPvPMap reports whether a fix's UiMap id is a battleground map.
func IsInstancedPvPMap(uiMapID int) bool { _, ok := pvpUIMapIDs[uiMapID]; return ok }

// IsOpenWorldContinent reports whether a ZONE_CHANGE instance id is a continent (Eastern Kingdoms 0, Kalimdor 1, Outland 530,
// Northrend 571): entering one always ends a battleground or an arena.
func IsOpenWorldContinent(id int) bool { return id == 0 || id == 1 || id == 530 || id == 571 }

// isOpenWorldUIMap: Forever's open-world UiMap ids (zones and cities, QuestieDB uiMapIdToAreaId) are 1411..1458; a chart in that
// range is never blocked by its name alone.
func isOpenWorldUIMap(id int) bool { return id >= 1411 && id <= 1458 }

// IsInstancedPvPZone reports whether a zone name is a battleground or an arena.
func IsInstancedPvPZone(name string) bool {
	return pvpZoneNames[strings.ToLower(strings.TrimSpace(name))]
}

// StripInstancedPvP removes everything that was seen in a battleground or an arena and returns the rest with how many
// fixes and kills were dropped (a contact whose fixes are all dropped counts once per fix). A map is blocked by its UiMap id, or by the zone name of the chart that
// describes it in the same ping. A contact whose fixes are all dropped is dropped whole; a contact with no fixes stays.
// The ping is not modified.
func StripInstancedPvP(p Ping) (Ping, int) {
	blocked := map[int]bool{}
	for _, c := range p.Charts {
		if IsInstancedPvPMap(c.MapID) || (IsInstancedPvPZone(c.Zone) && !isOpenWorldUIMap(c.MapID)) {
			blocked[c.MapID] = true
		}
	}
	isBlocked := func(id int) bool { return blocked[id] || IsInstancedPvPMap(id) }
	dropped := 0
	out := p
	out.Contacts = make([]Contact, 0, len(p.Contacts))
	for _, c := range p.Contacts {
		keep := make([]Fix, 0, len(c.Fixes))
		for _, f := range c.Fixes {
			if isBlocked(f.MapID) {
				dropped++
				continue
			}
			keep = append(keep, f)
		}
		if len(c.Fixes) > 0 && len(keep) == 0 {
			continue
		}
		c.Fixes = keep
		out.Contacts = append(out.Contacts, c)
	}
	out.Kills = make([]Kill, 0, len(p.Kills))
	for _, k := range p.Kills {
		if isBlocked(k.MapID) {
			dropped++
			continue
		}
		out.Kills = append(out.Kills, k)
	}
	out.Charts = make([]Chart, 0, len(p.Charts))
	for _, c := range p.Charts {
		if !isBlocked(c.MapID) {
			out.Charts = append(out.Charts, c)
		}
	}
	return out, dropped
}
