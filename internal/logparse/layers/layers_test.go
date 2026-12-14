package layers

import (
	"testing"
	"time"

	"crimsonledger/internal/logparse/parser"
)

var t0 = time.Date(2026, 11, 10, 21, 0, 0, 0, time.UTC)

func creature(zone int, inst string) string {
	return "Creature-0-6835-" + inst + "-" + itoa(zone) + "-1397-0001738601"
}
func itoa(n int) string { return string(rune('0'+n/10)) + string(rune('0'+n%10)) }

func hit(sec int, guid string, mine bool) parser.Event {
	f := uint32(0x548)
	if mine {
		f = 0x511
	}
	return parser.Event{Time: t0.Add(time.Duration(sec) * time.Second), Type: "SPELL_DAMAGE",
		Src: parser.Unit{GUID: "Player-1-0000AAAA", Flags: f}, Dst: parser.Unit{GUID: guid, Flags: 0xa28}}
}

func TestKeyOf(t *testing.T) {
	tests := []struct {
		guid, key string
		ok        bool
	}{
		{creature(11, "0"), "6835-11", true}, {creature(11, "2"), "", true}, {"Player-1-0000AAAA", "", false},
		{"Pet-0-6835-0-11-1-2", "", false}, {"Creature-0-x-0-11-1-2", "", false}, {"Creature-0-6835", "", false},
	}
	for _, tc := range tests {
		if k, ok := KeyOf(tc.guid); k != tc.key || ok != tc.ok {
			t.Errorf("KeyOf(%q) = %q,%v want %q,%v", tc.guid, k, ok, tc.key, tc.ok)
		}
	}
}

func TestDetector_NeedsTwoSightingsAndSurvivesAFlap(t *testing.T) {
	var d Detector
	if _, ch := d.Apply(hit(1, creature(11, "0"), true)); ch {
		t.Fatal("one sighting must not switch")
	}
	if k, ch := d.Apply(hit(3, creature(11, "0"), true)); !ch || k != "6835-11" {
		t.Fatalf("got %q %v", k, ch)
	}
	d.Apply(hit(4, creature(12, "0"), true)) // stray
	if d.Layer() != "6835-11" {
		t.Fatal("one stray sighting changed the layer")
	}
	d.Apply(hit(5, creature(11, "0"), true))
	d.Apply(hit(6, creature(12, "0"), true))
	if k, ch := d.Apply(hit(7, creature(12, "0"), true)); !ch || k != "6835-12" {
		t.Fatalf("hop not detected: %q %v", k, ch)
	}
}

func TestDetector_IgnoresOthersAndSlowSightings(t *testing.T) {
	var d Detector
	d.Apply(hit(1, creature(11, "0"), false)) // not me
	d.Apply(hit(2, creature(11, "0"), false))
	if d.Layer() != "" {
		t.Fatal("events without the log owner must be ignored")
	}
	d.Apply(hit(10, creature(11, "0"), true))
	if _, ch := d.Apply(hit(30, creature(11, "0"), true)); ch {
		t.Fatal("sightings 20 s apart must not confirm")
	}
}
