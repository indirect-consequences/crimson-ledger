package pipeline

import (
	"fmt"
	"io"
	"time"

	"crimsonledger/internal/domain"
	"crimsonledger/internal/logparse/kills"
	"crimsonledger/internal/logparse/layers"
	"crimsonledger/internal/logparse/parser"
	"crimsonledger/internal/logparse/ruleset"
	"crimsonledger/internal/logparse/tracker"
)

// Batcher applies events to a tracker and a kill detector and cuts the result into pings that respect
// the server's limits. It is owned by one goroutine.
type Batcher struct {
	source      string // fixed label; "" means derive it from the log owner
	seed        string
	fixedRules  domain.Ruleset // "" = auto-detect
	detected    domain.Ruleset
	maxContacts int
	rand        io.Reader
	tr          *tracker.Tracker
	kd          *kills.Detector
	ld          layers.Detector
	pending     []domain.Kill
	pvp         bool // the log owner is in a battleground or an arena: nothing seen there is recorded
	contacts    int // contacts sent so far (a counter for the UI)
}

// BatcherOptions configure a Batcher.
type BatcherOptions struct {
	Source      string    // fixed label (tests); empty derives it from the combat log (domain.DeriveSource)
	SourceSeed  string    // stable, non-secret seed for the fallback label (the API key id)
	Ruleset     string    // "auto" or a ruleset name
	MaxContacts int       // per ping, 1..domain.MaxContacts
	Rand        io.Reader // source of UUID bytes
}

// NewBatcher returns a Batcher.
func NewBatcher(o BatcherOptions) *Batcher {
	b := &Batcher{source: o.Source, seed: o.SourceSeed, maxContacts: o.MaxContacts, rand: o.Rand, tr: tracker.New(""), kd: kills.New(), detected: domain.RulesetPvP}
	if b.maxContacts <= 0 || b.maxContacts > domain.MaxContacts {
		b.maxContacts = domain.MaxContacts
	}
	if id, ok := ruleset.Parse(o.Ruleset); ok {
		b.fixedRules = domain.Ruleset(id)
	}
	return b
}

// Apply feeds one event.
func (b *Batcher) Apply(ev parser.Event) {
	b.trackPvP(ev)
	if b.pvp && ev.Type != "ZONE_CHANGE" && ev.Type != "MAP_CHANGE" {
		return // competitive instanced PvP is not part of the open-world picture
	}
	b.tr.Apply(ev)
	b.ld.Apply(ev)
	if k, ok := b.kd.Apply(ev); ok && len(b.pending) < domain.MaxKills*4 {
		b.pending = append(b.pending, k)
	}
	if b.fixedRules == "" {
		b.detect(ev)
	}
}

// trackPvP keeps b.pvp. Two signals turn it on: a ZONE_CHANGE to a listed battleground/arena (id or name), and a Creature or
// Vehicle GUID whose instance field is a listed id (the client does not always log a ZONE_CHANGE for an instance, and a log may
// start inside one). Only a continent ZONE_CHANGE or an open-world creature (instance field 0) turns it off, so a sub-zone line
// or an unlisted id inside a battleground never re-enables recording.
func (b *Batcher) trackPvP(ev parser.Event) {
	if ev.Type == "ZONE_CHANGE" {
		switch {
		case domain.IsInstancedPvPInstance(ev.ZoneID) || domain.IsInstancedPvPZone(ev.Zone):
			b.pvp = true
		case domain.IsOpenWorldContinent(ev.ZoneID):
			b.pvp = false
		}
		return
	}
	for _, g := range [...]string{ev.Src.GUID, ev.Dst.GUID} {
		id, ok := layers.InstanceID(g)
		switch {
		case !ok:
		case id == 0:
			b.pvp = false
		case domain.IsInstancedPvPInstance(id):
			b.pvp = true
		}
	}
}

func (b *Batcher) detect(ev parser.Event) {
	for _, raw := range [...]string{ev.Src.Name, ev.Dst.Name} {
		if raw == "" {
			continue
		}
		if id, ok := ruleset.DetectFromRawName(raw); ok {
			b.detected = domain.Ruleset(id)
		}
	}
}

// Source is the label sent with pings: the fixed one, else derived from the log owner and realm.
func (b *Batcher) Source() string {
	if b.source != "" {
		return b.source
	}
	return domain.DeriveSource(b.tr.Owner(), b.tr.Realm(), b.seed)
}

// Layer is the layer the log owner is in ("" while unknown).
func (b *Batcher) Layer() string { return b.ld.Layer() }

// stampLayer puts the current layer on the ping, its fixes and its kills (nothing when the layer is unknown).
func (b *Batcher) stampLayer(p *domain.Ping) {
	l := b.ld.Layer()
	if l == "" {
		return
	}
	p.Layer = l
	for i := range p.Contacts {
		for j := range p.Contacts[i].Fixes {
			p.Contacts[i].Fixes[j].Layer = l
		}
	}
	for i := range p.Kills {
		p.Kills[i].Layer = l
	}
}

// ContactsSent is how many contact records were put into pings so far.
func (b *Batcher) ContactsSent() int { return b.contacts }

// Flush returns the pings to send now: none when nothing changed, several when more than maxContacts
// contacts changed. Kills ride on the first pings. Every ping has a fresh batchId.
func (b *Batcher) Flush(now time.Time) ([]domain.Ping, error) {
	contacts := b.tr.Flush(now)
	if len(contacts) == 0 && len(b.pending) == 0 {
		return nil, nil
	}
	var out []domain.Ping
	for len(contacts) > 0 || len(b.pending) > 0 {
		n := min(len(contacts), b.maxContacts)
		p, err := b.newPing(now, contacts[:n])
		if err != nil {
			return out, err
		}
		contacts = contacts[n:]
		k := min(len(b.pending), domain.MaxKills)
		p.Kills, b.pending = b.pending[:k:k], b.pending[k:]
		p.Charts = b.chartsFor(p)
		b.stampLayer(&p)
		b.contacts += n
		out = append(out, p)
	}
	return out, nil
}

func (b *Batcher) newPing(now time.Time, contacts []domain.Contact) (domain.Ping, error) {
	id, err := newUUIDv4(b.rand)
	if err != nil {
		return domain.Ping{}, fmt.Errorf("make batch id: %w", err)
	}
	rules := b.fixedRules
	if rules == "" {
		rules = b.detected
	}
	return domain.Ping{BatchID: id, Source: b.Source(), Ruleset: rules, SentAt: now.UnixMilli(),
		Contacts: append([]domain.Contact{}, contacts...), Charts: []domain.Chart{}, Kills: []domain.Kill{}}, nil
}

func (b *Batcher) chartsFor(p domain.Ping) []domain.Chart {
	ids := map[int]struct{}{}
	for _, c := range p.Contacts {
		for _, f := range c.Fixes {
			ids[f.MapID] = struct{}{}
		}
	}
	for _, k := range p.Kills {
		ids[k.MapID] = struct{}{}
	}
	charts := b.tr.Charts(ids)
	if len(charts) > domain.MaxCharts {
		charts = charts[:domain.MaxCharts]
	}
	if charts == nil {
		charts = []domain.Chart{}
	}
	return charts
}

// newUUIDv4 builds a version 4 UUID from 16 bytes of r.
func newUUIDv4(r io.Reader) (string, error) {
	var b [16]byte
	if _, err := io.ReadFull(r, b[:]); err != nil {
		return "", err
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16]), nil
}
