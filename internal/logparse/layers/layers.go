// Package layers finds the layer the log owner is in. Creature and vehicle GUIDs are
// "Creature-0-<serverId>-<instanceId>-<zoneUid>-<npcId>-<spawnUid>": instanceId is 0 in the open world and zoneUid
// differs between layered copies of a zone, so the layer key is "<serverId>-<zoneUid>". Instances have no layer.
// A new layer needs two sightings within 5 s before it replaces the current one. Not safe for concurrent use.
package layers

import (
	"strconv"
	"strings"
	"time"

	"crimsonledger/internal/logparse/parser"
)

const confirmWindow = 5 * time.Second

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

func digits(s string) bool { _, err := strconv.ParseUint(s, 10, 32); return err == nil }

// Detector tracks the current layer.
type Detector struct {
	current string
	cand    string
	candAt  time.Time
	seen    int
}

// Layer is the current layer key ("" while unknown).
func (d *Detector) Layer() string { return d.current }

// Apply consumes one event and returns the new layer key when it changed.
func (d *Detector) Apply(ev parser.Event) (string, bool) {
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
			d.cand = ""
			return "", false
		}
		if k == d.cand && ev.Time.Sub(d.candAt) <= confirmWindow {
			if d.seen++; d.seen >= 2 {
				d.current, d.cand = k, ""
				return k, true
			}
			return "", false
		}
		d.cand, d.candAt, d.seen = k, ev.Time, 1
		return "", false
	}
	return "", false
}
