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

func zoneChange(sec int, name string) parser.Event {
	return parser.Event{Time: t0.Add(time.Duration(sec) * time.Second), Type: "ZONE_CHANGE", Zone: name}
}

func detected(t *testing.T) *Detector {
	t.Helper()
	d := &Detector{}
	d.Apply(zoneChange(0, "Elwynn Forest"))
	d.Apply(hit(1, creature(11, "0"), true))
	if _, ch := d.Apply(hit(2, creature(11, "0"), true)); !ch {
		t.Fatal("setup: layer not detected")
	}
	return d
}

func TestDetector_ZoneChangeForgetsTheLayerButRepeatsDoNot(t *testing.T) {
	d := detected(t)
	d.Apply(zoneChange(10, "Elwynn Forest")) // the log repeats the zone you are in
	if d.Layer() != "6835-11" {
		t.Fatalf("same zone dropped the layer: %q", d.Layer())
	}
	d.Apply(zoneChange(20, "Westfall"))
	if d.Layer() != "" {
		t.Fatalf("a new zone must drop the layer, got %q", d.Layer())
	}
	d.Apply(hit(21, creature(12, "0"), true))
	if k, ch := d.Apply(hit(22, creature(12, "0"), true)); !ch || k != "6835-12" || d.Layer() != "6835-12" {
		t.Fatalf("a layer must be detected again from scratch: %q %v", k, ch)
	}
}

func TestDetector_FirstZoneChangeOnlyRecordsTheZone(t *testing.T) {
	d := &Detector{}
	d.Apply(hit(1, creature(11, "0"), true))
	d.Apply(hit(2, creature(11, "0"), true))
	d.Apply(zoneChange(3, "Elwynn Forest"))
	if d.Layer() != "6835-11" {
		t.Fatalf("the first ZONE_CHANGE must not clear a layer: %q", d.Layer())
	}
}

func TestDetector_LayerExpiresAfterThirtyMinutesAndSeeingItAgainRestartsTheClock(t *testing.T) {
	d := detected(t) // confirmed at +2 s
	other := parser.Event{Time: t0.Add(2*time.Second + Lifetime), Type: "SPELL_DAMAGE"}
	d.Apply(other)
	if d.Layer() != "6835-11" {
		t.Fatal("exactly at the limit the layer still holds")
	}
	d.Apply(parser.Event{Time: other.Time.Add(time.Second), Type: "SPELL_DAMAGE"}) // any event moves the log clock
	if d.Layer() != "" {
		t.Fatalf("after 30 minutes the layer must be dropped, got %q", d.Layer())
	}
	d.Apply(hit(2*60*60, creature(11, "0"), true)) // an expired layer is not trusted: one stray sighting restores nothing
	if d.Layer() != "" {
		t.Fatalf("one sighting after expiry must not restore the layer: %q", d.Layer())
	}
	d.Apply(hit(2*60*60+1, creature(11, "0"), true)) // two within 5 s do
	if d.Layer() != "6835-11" {
		t.Fatalf("two sightings must restore the layer: %q", d.Layer())
	}
	d.Apply(parser.Event{Time: t0.Add(2*60*60*time.Second + time.Second + Lifetime), Type: "SPELL_DAMAGE"})
	if d.Layer() != "6835-11" {
		t.Fatal("the 30 minutes restart at the new confirmation")
	}
	// a sighting inside the lifetime restarts it
	d.Apply(hit(2*60*60+20*60, creature(11, "0"), true))
	d.Apply(parser.Event{Time: t0.Add(2*60*60*time.Second + 20*time.Minute + Lifetime), Type: "SPELL_DAMAGE"})
	if d.Layer() != "6835-11" {
		t.Fatal("seeing the layer again inside the lifetime must restart the 30 minutes")
	}
}

func TestDetector_ExpiredLayerNeedsTwoSightingsOfADifferentKey(t *testing.T) {
	d := detected(t)
	late := 2 * 60 * 60
	d.Apply(hit(late, creature(12, "0"), true))
	if d.Layer() != "" {
		t.Fatal("one sighting of another key must not revive anything")
	}
	d.Apply(hit(late+1, creature(12, "0"), true))
	if d.Layer() != "6835-12" {
		t.Fatalf("got %q", d.Layer())
	}
}

func TestDetector_AnOlderLineNeverShortensTheLifetime(t *testing.T) {
	d := detected(t)
	d.Apply(hit(600, creature(11, "0"), true))
	d.Apply(hit(1, creature(11, "0"), true)) // a replayed line from long ago
	d.Apply(parser.Event{Time: t0.Add(600*time.Second + Lifetime), Type: "SPELL_DAMAGE"})
	if d.Layer() != "6835-11" {
		t.Fatal("an old timestamp must not move the confirmation back")
	}
}

func TestDetector_ZoneChangeThenQuickConfirmation(t *testing.T) {
	d := detected(t)
	d.Apply(zoneChange(10, "Westfall"))
	d.Apply(hit(11, creature(12, "0"), true))
	if _, ch := d.Apply(hit(14, creature(12, "0"), true)); !ch || d.Layer() != "6835-12" {
		t.Fatal("a layer confirmed right after the zone change must be accepted")
	}
}

func TestDetector_LogClockNeverMovesBackwards(t *testing.T) {
	d := detected(t)
	d.Apply(parser.Event{Time: t0.Add(time.Hour), Type: "SPELL_DAMAGE"})
	d.Apply(parser.Event{Time: t0, Type: "SPELL_DAMAGE"}) // an old context line
	if d.Layer() != "" {
		t.Fatal("an older event must not rewind the clock")
	}
}
