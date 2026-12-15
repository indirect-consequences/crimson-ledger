// Package layers finds the layer the log owner is in. Creature and vehicle GUIDs are
// "Creature-0-<serverId>-<instanceId>-<zoneUid>-<npcId>-<spawnUid>": instanceId is 0 in the open world and zoneUid
// differs between layered copies of a zone, so the layer key is "<serverId>-<zoneUid>". Instances have no layer.
// A new layer needs two sightings within 5 s before it replaces the current one. The layer is only trusted while the zone
// is unchanged and for Lifetime after it was last seen: Layer() is "" afterwards (pings then go to "All layers").
// Not safe for concurrent use.
package layers

import (
	"strconv"
	"strings"
	"time"

	"crimsonledger/internal/logparse/parser"
)

const confirmWindow = 5 * time.Second

// Lifetime is how long a layer is posted under after it was last detected; seeing it again restarts the time.
const Lifetime = 30 * time.Minute

// KeyOf returns the layer key of a creature or vehicle GUID. ok is false for other GUIDs; the key is "" for instances.
func KeyOf(guid string) (key string, ok bool) {
	if !strings.HasPrefix(guid, "Creature-") && !strings.HasPrefix(guid, "Vehicle-") {
		return "", false
	}
	p := strings.Split(guid, "-")
	if len(p) < 7 || !digits(p[2]) || !digits(p[3]) || !digits(p[4]) {
		return "", false
	}
	if p[3] != "0" {
		return "", true
	}
	return p[2] + "-" + p[4], true
}

// InstanceID returns the instance (map) id in a creature or vehicle GUID: 0 in the open world, the map id inside an instance
// (seen in real Forever logs for dungeons: 34, 229/230, 329, 429, 3065; documented, not observed, for battlegrounds). ok is false for other GUIDs.
func InstanceID(guid string) (id int, ok bool) {
	if !strings.HasPrefix(guid, "Creature-") && !strings.HasPrefix(guid, "Vehicle-") {
		return 0, false
	}
	p := strings.Split(guid, "-")
	if len(p) < 7 {
		return 0, false
	}
	n, err := strconv.ParseUint(p[3], 10, 32)
	return int(n), err == nil
}

func digits(s string) bool { _, err := strconv.ParseUint(s, 10, 32); return err == nil }

// Detector tracks the current layer.
type Detector struct {
	current     string
	cand        string
	candAt      time.Time
	seen        int
	confirmedAt time.Time // log time the current layer was last detected
	now         time.Time // newest event time seen: the log clock, so expiry needs no timer
	zone        string    // name from the last ZONE_CHANGE
}

// Layer is the layer to post under: "" while unknown, after a zone change, and once Lifetime has passed since it was last seen.
func (d *Detector) Layer() string {
	if d.current == "" || d.now.Sub(d.confirmedAt) > Lifetime {
		return ""
	}
	return d.current
}

// Apply consumes one event and returns the new layer key when it changed.
func (d *Detector) Apply(ev parser.Event) (string, bool) {
	if ev.Time.After(d.now) {
		d.now = ev.Time
	}
	if d.current != "" && d.now.Sub(d.confirmedAt) > Lifetime {
		d.current, d.cand, d.seen = "", "", 0 // no longer trusted: the usual two sightings must confirm it again (stray creatures exist)
	}
	if ev.Type == "ZONE_CHANGE" {
		d.zoneChange(ev.Zone)
		return "", false
	}
	if !parser.IsMine(ev.Src.Flags) && !parser.IsMine(ev.Dst.Flags) {
		return "", false
	}
	for _, u := range [...]parser.Unit{ev.Src, ev.Dst} {
		if parser.IsMine(u.Flags) {
			continue
		}
		k, ok := KeyOf(u.GUID)
		if !ok {
			continue
		}
		if k == d.current {
			d.cand, d.confirmedAt = "", latest(d.confirmedAt, ev.Time) // seen again: the 30 minutes start over
			return "", false
		}
		if k == d.cand && ev.Time.Sub(d.candAt) <= confirmWindow {
			if d.seen++; d.seen >= 2 {
				d.current, d.cand, d.confirmedAt = k, "", latest(d.confirmedAt, ev.Time)
				return k, true
			}
			return "", false
		}
		d.cand, d.candAt, d.seen = k, ev.Time, 1
		return "", false
	}
	return "", false
}

func latest(a, b time.Time) time.Time {
	if b.After(a) {
		return b
	}
	return a
}

// zoneChange forgets the layer when the log owner enters a different zone. The log repeats ZONE_CHANGE for the zone
// the player is already in (reloads), and the first one of a log only records the zone
// (the log header or the tailer's context replay supplies it at start).
func (d *Detector) zoneChange(zone string) {
	if zone == "" || zone == d.zone {
		return
	}
	if d.zone != "" {
		d.current, d.cand, d.seen = "", "", 0
	}
	d.zone = zone
}
