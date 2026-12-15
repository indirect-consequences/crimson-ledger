package domain

import "testing"

func TestInstancedPvP_IDsAndNames(t *testing.T) {
	for _, id := range []int{30, 489, 529, 3005, 566, 559, 562, 572, 617, 618} {
		if !IsInstancedPvPInstance(id) {
			t.Errorf("instance %d must be instanced PvP", id)
		}
	}
	for _, id := range []int{0, 1, 33, 34, 429, 2999, 3065, 2959} { // continents, dungeons, Forever's Ruins of Lordaeron, Hall of Thanes, Dalaran
		if IsInstancedPvPInstance(id) {
			t.Errorf("instance %d is not instanced PvP", id)
		}
	}
	if !IsInstancedPvPMap(1460) || IsInstancedPvPMap(1426) || IsInstancedPvPMap(1453) {
		t.Error("uiMap 1460 (Warsong Gulch) yes; Dun Morogh and Stormwind no")
	}
	if !IsInstancedPvPZone(" Warsong Gulch ") || !IsInstancedPvPZone("The Ring of Valor") {
		t.Error("battleground and arena names must match, ignoring case and spaces")
	}
	for _, n := range []string{"Ruins of Lordaeron", "Alterac Mountains", "Arathi Highlands", "Stormwind City", "City of Dalaran", ""} {
		if IsInstancedPvPZone(n) {
			t.Errorf("%q is not a battleground or arena", n)
		}
	}
}

func TestStripInstancedPvP_NameAloneNeverBlocksAnOpenWorldMap(t *testing.T) {
	p := Ping{Contacts: []Contact{{GUID: "Player-1-A", Fixes: []Fix{{MapID: 1426}}}}, Charts: []Chart{{MapID: 1426, Zone: "Warsong Gulch"}}}
	if got, dropped := StripInstancedPvP(p); dropped != 0 || len(got.Contacts) != 1 || len(got.Charts) != 1 {
		t.Errorf("an open-world UiMap id keeps its fixes whatever its chart is called: %+v %d", got, dropped)
	}
	if !IsOpenWorldContinent(0) || !IsOpenWorldContinent(1) || IsOpenWorldContinent(489) || IsOpenWorldContinent(34) {
		t.Error("continents are 0, 1, 530 and 571 only")
	}
}

func TestStripInstancedPvP(t *testing.T) {
	fix := func(m int) Fix { return Fix{MapID: m, T: 1} }
	p := Ping{
		Contacts: []Contact{
			{GUID: "Player-1-A", Fixes: []Fix{fix(1426)}},
			{GUID: "Player-1-B", Fixes: []Fix{fix(1460)}}, // Warsong Gulch by UiMap id
			{GUID: "Player-1-C", Fixes: []Fix{fix(4242)}}, // unknown id, named by the chart below
			{GUID: "Player-1-D"},                          // no fix at all: stays
			{GUID: "Player-1-E", Fixes: []Fix{fix(1426), fix(1461)}},
		},
		Kills:  []Kill{{MapID: 1426}, {MapID: 1460}},
		Charts: []Chart{{MapID: 1426, Zone: "Dun Morogh"}, {MapID: 4242, Zone: "Eye of the Storm"}, {MapID: 1460, Zone: "Warsong Gulch"}},
	}
	got, dropped := StripInstancedPvP(p)
	var guids []string
	for _, c := range got.Contacts {
		guids = append(guids, c.GUID)
	}
	if len(guids) != 3 || guids[0] != "Player-1-A" || guids[1] != "Player-1-D" || guids[2] != "Player-1-E" {
		t.Errorf("contacts = %v", guids)
	}
	if len(got.Contacts[2].Fixes) != 1 || got.Contacts[2].Fixes[0].MapID != 1426 {
		t.Errorf("a contact keeps only its open-world fixes: %+v", got.Contacts[2].Fixes)
	}
	if len(got.Kills) != 1 || len(got.Charts) != 1 || got.Charts[0].MapID != 1426 {
		t.Errorf("kills %d charts %+v", len(got.Kills), got.Charts)
	}
	if dropped != 4 {
		t.Errorf("dropped = %d; want 4 (fixes of B, C and E, one kill)", dropped)
	}
	if len(p.Contacts) != 5 || len(p.Kills) != 2 {
		t.Error("the input ping must not change")
	}
}
