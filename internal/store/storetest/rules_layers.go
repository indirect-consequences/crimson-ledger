package storetest

import (
	"reflect"
	"time"

	"crimsonledger/internal/domain"
	"crimsonledger/internal/store"
)

// rule14Layers: layers are stored with fixes, kills and contacts, labelled in first-seen order per server and never
// renumbered, the sweep filters by layer, and pings without a layer behave exactly as before.
func rule14Layers(e *env) {
	t1 := e.ago(5 * time.Minute)
	t2 := e.ago(2 * time.Minute)
	fix := func(t int64, layer string) domain.Fix { f := aFix(t, 1411, 5, 5); f.Layer = layer; return f }

	// Ping 1: a ping-level layer is inherited by fixes and contacts that carry none.
	p1 := e.aPing(withContacts(aContact(guid(60), "Ann", t1, aFix(t1, 1411, 5, 5))))
	p1.Layer = "6835-11"
	e.apply(p1)
	// Ping 2: a different layer on the same server, set on the fix itself, and one on a second server.
	e.apply(e.aPing(withContacts(aContact(guid(61), "Bob", t2, fix(t2, "6835-12")))))
	e.apply(e.aPing(withContacts(aContact(guid(62), "Cy", t2, fix(t2, "7000-3")))))
	// A contact with no layer at all.
	e.apply(e.aPing(withContacts(aContact(guid(63), "NoLayer", t2, aFix(t2, 1411, 5, 5)))))

	got, err := e.s.Layers(e.ctx, domain.RulesetPvP)
	if err != nil {
		e.t.Fatalf("Layers: %v", err)
	}
	labels := map[string]string{}
	for _, l := range got {
		labels[l.Key] = l.Label
	}
	want := map[string]string{"6835-11": "Layer 1", "6835-12": "Layer 2", "7000-3": "Layer 1"}
	if !reflect.DeepEqual(labels, want) {
		e.t.Errorf("layer labels = %v; want %v (per-server first-seen numbering)", labels, want)
	}
	if len(got) > 0 && got[0].LastSeen < got[len(got)-1].LastSeen {
		e.t.Errorf("layers must be most recently seen first: %+v", got)
	}

	layerSweep := func(l string) []string {
		rows, err := e.s.Sweep(e.ctx, store.SweepQuery{Ruleset: domain.RulesetPvP, Now: e.clock.Now(), Layer: l})
		if err != nil {
			e.t.Fatalf("Sweep(layer %q): %v", l, err)
		}
		return sweepGUIDs(rows)
	}
	if g := layerSweep("6835-11"); !reflect.DeepEqual(g, []string{guid(60)}) {
		e.t.Errorf("sweep layer 6835-11 = %v", g)
	}
	if g := layerSweep("6835-12"); !reflect.DeepEqual(g, []string{guid(61)}) {
		e.t.Errorf("sweep layer 6835-12 = %v", g)
	}
	if g := layerSweep(""); len(g) != 4 {
		e.t.Errorf("sweep without a layer filter must return everyone, got %v", g)
	}
	rows, _ := e.s.Sweep(e.ctx, store.SweepQuery{Ruleset: domain.RulesetPvP, Now: e.clock.Now(), GUID: guid(60)})
	if len(rows) != 1 || rows[0].Layer != "6835-11" {
		e.t.Errorf("sweep row should carry its layer: %+v", rows)
	}

	// Labels never change when more layers arrive, and a repeated batch changes nothing.
	e.apply(e.aPing(withContacts(aContact(guid(64), "Di", t2, fix(t2, "6835-10")))))
	got2, _ := e.s.Layers(e.ctx, domain.RulesetPvP)
	for _, l := range got2 {
		if old, ok := labels[l.Key]; ok && old != l.Label {
			e.t.Errorf("label of %s changed from %s to %s", l.Key, old, l.Label)
		}
		if l.Key == "6835-10" && l.Label != "Layer 3" {
			e.t.Errorf("new layer on server 6835 should be Layer 3, got %s", l.Label)
		}
	}
	// The layer belongs to the contact's newest fix: a newer fix without a layer clears it, an older ping changes nothing,
	// and a ping without any fix leaves it alone.
	layerOf := func(g string) string {
		rows, err := e.s.Sweep(e.ctx, store.SweepQuery{Ruleset: domain.RulesetPvP, Now: e.clock.Now(), GUID: g})
		if err != nil || len(rows) != 1 {
			e.t.Fatalf("Sweep(%s): %v %+v", g, err, rows)
		}
		return rows[0].Layer
	}
	t3, t4, t5 := e.ago(90*time.Second), e.ago(60*time.Second), e.ago(30*time.Second)
	e.apply(e.aPing(withContacts(aContact(guid(60), "Ann", t4, aFix(t4, 1411, 6, 6))))) // layerless and newer
	if got := layerOf(guid(60)); got != "" {
		e.t.Errorf("a newer layerless fix must clear the layer, got %q", got)
	}
	old := e.aPing(withContacts(aContact(guid(60), "Ann", t3, fix(t3, "6835-12")))) // older than the layerless one
	e.apply(old)
	if got := layerOf(guid(60)); got != "" {
		e.t.Errorf("an older ping must not bring a layer back, got %q", got)
	}
	e.apply(e.aPing(withContacts(aContact(guid(60), "Ann", t5, fix(t5, "6835-12")))))
	e.apply(e.aPing(withContacts(aContact(guid(60), "Ann", e.ago(10*time.Second))))) // no fix at all
	if got := layerOf(guid(60)); got != "6835-12" {
		e.t.Errorf("a ping without a fix must keep the layer, got %q", got)
	}

	// Other rulesets are isolated.
	if other, _ := e.s.Layers(e.ctx, domain.RulesetRP); len(other) != 0 {
		e.t.Errorf("rp ruleset should have no layers: %+v", other)
	}
}
