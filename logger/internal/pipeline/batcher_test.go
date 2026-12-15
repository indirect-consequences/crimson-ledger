package pipeline

import (
	"fmt"
	"testing"
	"time"

	"crimsonledger/internal/domain"
	"crimsonledger/internal/logparse/layers"
	"crimsonledger/internal/logparse/parser"
)

var t0 = time.Date(2026, 11, 17, 12, 0, 0, 0, time.UTC)

// countRand yields a never-repeating byte stream, so generated batch ids differ.
type countRand struct{ n uint64 }

func (r *countRand) Read(p []byte) (int, error) {
	for i := range p {
		r.n++
		p[i] = byte(r.n * 2654435761 >> 7)
	}
	return len(p), nil
}

func zeroRand() *countRand { return &countRand{} }

func mapEv() parser.Event {
	return parser.Event{Type: "MAP_CHANGE", Map: &parser.MapBounds{ID: 1426, Name: "Dun Morogh", X0: -6000, X1: -4000, Y0: -1000, Y1: 1000}}
}

func playerEv(i int) parser.Event {
	g := fmt.Sprintf("Player-1-%08X", i)
	return parser.Event{Time: t0, Type: "SPELL_CAST_SUCCESS",
		Src:  parser.Unit{GUID: g, Name: fmt.Sprintf("N%d-Realm-PvP-US", i), Flags: 0x548},
		Info: &parser.Info{GUID: g, X: -5000, Y: 0, MapID: 1426, HasPos: true}}
}

func newBatcher(rules string) *Batcher {
	return NewBatcher(BatcherOptions{Source: "test", Ruleset: rules, MaxContacts: 200, Rand: zeroRand()})
}

func TestBatcher_EmptyFlushSendsNothing(t *testing.T) {
	b := newBatcher("auto")
	pings, err := b.Flush(t0)
	if err != nil || len(pings) != 0 {
		t.Errorf("pings=%d err=%v, want none", len(pings), err)
	}
}

func TestBatcher_SplitsAtMaxContactsAndPingsValidate(t *testing.T) {
	b := newBatcher("auto")
	b.Apply(mapEv())
	for i := 0; i < 450; i++ {
		b.Apply(playerEv(i))
	}
	pings, err := b.Flush(t0)
	if err != nil {
		t.Fatal(err)
	}
	if len(pings) != 3 || len(pings[0].Contacts) != 200 || len(pings[2].Contacts) != 50 {
		t.Fatalf("got %d pings", len(pings))
	}
	seen := map[string]bool{}
	for _, p := range pings {
		if err := domain.ValidatePing(p, t0); err != nil {
			t.Fatalf("invalid ping: %v", err)
		}
		if seen[p.BatchID] {
			t.Errorf("batchId %s reused", p.BatchID)
		}
		seen[p.BatchID] = true
	}
}

func TestBatcher_BatchIDsAreUnique(t *testing.T) {
	b := NewBatcher(BatcherOptions{Source: "t", Ruleset: "pvp", MaxContacts: 1, Rand: zeroRand()})
	b.Apply(mapEv())
	b.Apply(playerEv(1))
	b.Apply(playerEv(2))
	pings, _ := b.Flush(t0)
	if len(pings) != 2 || pings[0].BatchID == pings[1].BatchID || !domain.IsUUIDv4(pings[0].BatchID) {
		t.Errorf("ids %q %q", pings[0].BatchID, pings[1].BatchID)
	}
}

func TestBatcher_DeterministicOrder(t *testing.T) {
	b := newBatcher("pvp")
	b.Apply(mapEv())
	for _, i := range []int{5, 1, 9, 3} {
		b.Apply(playerEv(i))
	}
	pings, _ := b.Flush(t0)
	for i := 1; i < len(pings[0].Contacts); i++ {
		if pings[0].Contacts[i-1].GUID >= pings[0].Contacts[i].GUID {
			t.Fatal("contacts not sorted by GUID")
		}
	}
}

func TestBatcher_Ruleset(t *testing.T) {
	tests := []struct {
		name, cfg string
		want      domain.Ruleset
	}{
		{"configured wins", "rp", domain.RulesetRP},
		{"detected from realm token", "auto", domain.RulesetPvP},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			b := newBatcher(tc.cfg)
			b.Apply(mapEv())
			b.Apply(playerEv(1))
			pings, _ := b.Flush(t0)
			if pings[0].Ruleset != tc.want {
				t.Errorf("ruleset = %s, want %s", pings[0].Ruleset, tc.want)
			}
		})
	}
}

func TestBatcher_AutoDetectsRPPvP(t *testing.T) {
	b := newBatcher("auto")
	b.Apply(mapEv())
	e := playerEv(1)
	e.Src.Name = "Nia-Realm-RP-PvP-US"
	b.Apply(e)
	pings, _ := b.Flush(t0)
	if pings[0].Ruleset != domain.RulesetRPPvP {
		t.Errorf("ruleset = %s", pings[0].Ruleset)
	}
}

func TestBatcher_KillsRideAlongWithCharts(t *testing.T) {
	b := newBatcher("pvp")
	b.Apply(mapEv())
	a, v := playerEv(1), playerEv(2)
	b.Apply(a)
	b.Apply(v)
	b.Apply(parser.Event{Time: t0, Type: "SPELL_DAMAGE", IsDamage: true, Src: a.Src, Dst: v.Src, Info: v.Info})
	b.Apply(parser.Event{Time: t0.Add(time.Second), Type: "UNIT_DIED", Dst: v.Src})
	pings, _ := b.Flush(t0)
	if len(pings[0].Kills) != 1 || len(pings[0].Charts) != 1 {
		t.Fatalf("kills=%d charts=%d", len(pings[0].Kills), len(pings[0].Charts))
	}
	if err := domain.ValidatePing(pings[0], t0); err != nil {
		t.Fatal(err)
	}
}

func TestBatcher_DerivesSourceFromTheLogOwner(t *testing.T) {
	b := NewBatcher(BatcherOptions{SourceSeed: "k3f9a2x1", Ruleset: "auto", MaxContacts: 200, Rand: zeroRand()})
	if got, want := b.Source(), domain.FallbackSource("k3f9a2x1"); got != want {
		t.Fatalf("before the owner is seen: got %q want %q", got, want)
	}
	b2 := NewBatcher(BatcherOptions{Source: "fixed", Ruleset: "auto", MaxContacts: 200, Rand: zeroRand()})
	if b2.Source() != "fixed" {
		t.Fatalf("fixed source ignored: %q", b2.Source())
	}
}

func hitEv(sec int, guid string) parser.Event {
	return parser.Event{Time: t0.Add(time.Duration(sec) * time.Second), Type: "SPELL_DAMAGE",
		Src: parser.Unit{GUID: "Player-1-0000AAAA", Name: "Me-Realm-PvP-US", Flags: 0x511}, Dst: parser.Unit{GUID: guid, Flags: 0xa28},
		Info: &parser.Info{GUID: "Player-1-0000AAAA", X: -5000, Y: 0, MapID: 1426, HasPos: true}}
}

func TestBatcher_StampsTheLayerOnPingFixesAndKills(t *testing.T) {
	b := newBatcher("auto")
	b.Apply(mapEv())
	boar := "Creature-0-6835-0-11-1397-0000F38640"
	b.Apply(hitEv(1, boar))
	pings, _ := b.Flush(t0)
	if len(pings) == 0 || pings[0].Layer != "" {
		t.Fatalf("a single sighting must not set a layer: %+v", pings)
	}
	b.Apply(hitEv(2, boar))
	b.Apply(hitEv(3, boar))
	pings, err := b.Flush(t0.Add(time.Minute))
	if err != nil || len(pings) == 0 {
		t.Fatalf("flush: %v %d", err, len(pings))
	}
	p := pings[0]
	if p.Layer != "6835-11" || b.Layer() != "6835-11" {
		t.Fatalf("ping layer %q", p.Layer)
	}
	for _, c := range p.Contacts {
		for _, f := range c.Fixes {
			if f.Layer != "6835-11" {
				t.Fatalf("fix layer %q", f.Layer)
			}
		}
	}
	if err := domain.ValidatePing(p, t0.Add(time.Minute)); err != nil {
		t.Fatalf("invalid ping: %v", err)
	}
}

// A layered ping, then none after a zone change, then none once 30 minutes passed, then layered again after two sightings.
func TestBatcher_PostsTheLayerOnlyWhileItHolds(t *testing.T) {
	b := newBatcher("auto")
	b.Apply(mapEv())
	boar := "Creature-0-6835-0-11-1397-0000F38640"
	other := "Creature-0-6835-0-12-1397-0000F38641"
	b.Apply(parser.Event{Time: t0, Type: "ZONE_CHANGE", Zone: "Dun Morogh"})
	b.Apply(hitEv(1, boar))
	b.Apply(hitEv(2, boar))
	layerOf := func(i int, at time.Time) string {
		b.Apply(playerEvAt(i, at))
		pings, err := b.Flush(at)
		if err != nil || len(pings) == 0 {
			t.Fatalf("flush: %v %d", err, len(pings))
		}
		return pings[0].Layer
	}
	if got := layerOf(1, t0.Add(3*time.Second)); got != "6835-11" {
		t.Fatalf("first ping layer %q", got)
	}
	b.Apply(parser.Event{Time: t0.Add(10 * time.Second), Type: "ZONE_CHANGE", Zone: "Loch Modan"})
	if got := layerOf(2, t0.Add(11*time.Second)); got != "" {
		t.Fatalf("after a zone change the ping must carry no layer, got %q", got)
	}
	b.Apply(hitEv(20, other))
	b.Apply(hitEv(21, other))
	if got := layerOf(3, t0.Add(22*time.Second)); got != "6835-12" {
		t.Fatalf("re-detected layer %q", got)
	}
	if got := layerOf(4, t0.Add(22*time.Second+layers.Lifetime+time.Second)); got != "" {
		t.Fatalf("after 30 minutes the ping must carry no layer, got %q", got)
	}
	if b.Layer() != "" {
		t.Fatalf("Batcher.Layer() must follow the same rule, got %q", b.Layer())
	}
}

func playerEvAt(i int, at time.Time) parser.Event {
	ev := playerEv(i)
	ev.Time = at
	return ev
}

// Nothing seen in a battleground or an arena is recorded, however the log shows it: the ZONE_CHANGE into it, or
// (for a log that starts inside) the instance field of the creature GUIDs. Leaving restores recording.
func TestBatcher_RecordsNothingInBattlegroundsAndArenas(t *testing.T) {
	flushed := func(b *Batcher, i int, at time.Time) int {
		b.Apply(playerEvAt(i, at))
		pings, err := b.Flush(at)
		if err != nil {
			t.Fatal(err)
		}
		n := 0
		for _, p := range pings {
			n += len(p.Contacts)
		}
		return n
	}
	b := newBatcher("auto")
	b.Apply(mapEv())
	b.Apply(parser.Event{Time: t0, Type: "ZONE_CHANGE", ZoneID: 0, Zone: "Stormwind City"})
	if flushed(b, 1, t0.Add(time.Second)) != 1 {
		t.Fatal("open world must be recorded")
	}
	b.Apply(parser.Event{Time: t0.Add(2 * time.Second), Type: "ZONE_CHANGE", ZoneID: 489, Zone: "Warsong Gulch"})
	if got := flushed(b, 2, t0.Add(3*time.Second)); got != 0 {
		t.Fatalf("Warsong Gulch: %d contacts recorded", got)
	}
	b.Apply(parser.Event{Time: t0.Add(4 * time.Second), Type: "ZONE_CHANGE", ZoneID: 0, Zone: "Eastern Kingdoms"})
	if flushed(b, 3, t0.Add(5*time.Second)) != 1 {
		t.Fatal("leaving the battleground must restore recording")
	}
	// An unknown id with an arena name is caught by the name; a dungeon with the same name as an old arena is not.
	b.Apply(parser.Event{Time: t0.Add(6 * time.Second), Type: "ZONE_CHANGE", ZoneID: 4242, Zone: "Nagrand Arena"})
	if flushed(b, 4, t0.Add(7*time.Second)) != 0 {
		t.Fatal("an arena by name must not be recorded")
	}
	b.Apply(parser.Event{Time: t0.Add(7500 * time.Millisecond), Type: "ZONE_CHANGE", ZoneID: 0, Zone: "Tirisfal Glades"})
	b.Apply(parser.Event{Time: t0.Add(8 * time.Second), Type: "ZONE_CHANGE", ZoneID: 2999, Zone: "Ruins of Lordaeron"})
	if flushed(b, 5, t0.Add(9*time.Second)) != 1 {
		t.Fatal("Forever's Ruins of Lordaeron is a dungeon, not an arena")
	}
	// Inside a battleground a sub-zone line with an unlisted id changes nothing; only a continent (or an open-world creature) ends it.
	b.Apply(parser.Event{Time: t0.Add(10 * time.Second), Type: "ZONE_CHANGE", ZoneID: 489, Zone: "Warsong Gulch"})
	b.Apply(parser.Event{Time: t0.Add(11 * time.Second), Type: "ZONE_CHANGE", ZoneID: 4242, Zone: "Silverwing Hold"})
	if flushed(b, 7, t0.Add(12*time.Second)) != 0 {
		t.Fatal("a sub-zone line must not re-enable recording inside a battleground")
	}
	b.Apply(hitEv(13, "Creature-0-6835-0-11-1397-0000F38640")) // an open-world creature: we are out
	if flushed(b, 8, t0.Add(14*time.Second)) < 1 {
		t.Fatal("an open-world creature must end the battleground state")
	}
	// A log that starts inside a battleground: no ZONE_CHANGE seen, the creature GUIDs name the map.
	c := newBatcher("auto")
	c.Apply(mapEv())
	c.Apply(hitEv(1, "Creature-0-6835-489-30111-1397-0000F38640"))
	if flushed(c, 6, t0.Add(2*time.Second)) != 0 {
		t.Fatal("creatures of instance 489 must switch recording off")
	}
}
