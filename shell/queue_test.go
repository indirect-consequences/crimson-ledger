package shell

import (
	"fmt"
	"strings"
	"testing"
)

// Outbound queue (plan section 4, "UI thread flooded by two apps"), validated on paper:
//
//	put(mod, ch, raw):  if ch not pending for mod: append ch to mod.order
//	                    mod.latest[ch] = raw                 // latest wins, position kept
//	take(max):          i = cursor; idle = 0; out = []
//	                    while len(out) < max and idle < n:
//	                        if mods[i] has a pending channel: pop its oldest channel -> out; idle = 0
//	                        else idle++
//	                        i = (i+1) % n
//	                    cursor = i                            // next flush starts after the last module served
//
// Trace: scout has a,b,c; ledger has x. take(2) -> [scout.a, ledger.x], cursor=scout. take(2) -> [scout.b, scout.c].
// Trace: both busy, max 1: flushes alternate scout, ledger, scout... so neither starves.

func item(m, ch, raw string) string { return m + "." + ch + "=" + raw }

func taken(q *queue, max int) string {
	var s []string
	for _, it := range q.take(max) {
		s = append(s, item(it.mod, it.channel, string(it.raw)))
	}
	return strings.Join(s, " ")
}

func TestQueue_LatestWinsPerModuleAndChannel(t *testing.T) {
	q := newQueue([]string{"scout", "ledger"})
	q.put("scout", "status", []byte("1"))
	q.put("scout", "status", []byte("2"))
	q.put("ledger", "status", []byte("9")) // same channel name, different module: kept apart
	q.put("scout", "status", []byte("3"))
	if got := taken(q, 10); got != "scout.status=3 ledger.status=9" {
		t.Fatalf("got %q", got)
	}
	if q.len() != 0 || taken(q, 10) != "" {
		t.Fatal("queue not empty after take")
	}
}

func TestQueue_KeepsFirstPositionOfAChannel(t *testing.T) {
	q := newQueue([]string{"scout"})
	q.put("scout", "a", []byte("1"))
	q.put("scout", "b", []byte("1"))
	q.put("scout", "a", []byte("2"))
	if got := taken(q, 10); got != "scout.a=2 scout.b=1" {
		t.Fatalf("got %q", got)
	}
}

func TestQueue_RoundRobinAcrossModules(t *testing.T) {
	q := newQueue([]string{"scout", "ledger"})
	for _, ch := range []string{"a", "b", "c"} {
		q.put("scout", ch, []byte("1"))
	}
	q.put("ledger", "x", []byte("1"))
	if got := taken(q, 2); got != "scout.a=1 ledger.x=1" {
		t.Fatalf("first flush %q", got)
	}
	if got := taken(q, 2); got != "scout.b=1 scout.c=1" {
		t.Fatalf("second flush %q", got)
	}
}

func TestQueue_NeitherModuleStarves(t *testing.T) {
	q := newQueue([]string{"scout", "ledger"})
	seen := map[string]int{}
	for i := 0; i < 100; i++ {
		// scout floods 50 distinct channels a flush, ledger only one
		for c := 0; c < 50; c++ {
			q.put("scout", fmt.Sprint("c", c), []byte("1"))
		}
		q.put("ledger", "tick", []byte(fmt.Sprint(i)))
		for _, it := range q.take(4) {
			seen[it.mod]++
		}
	}
	if seen["ledger"] < 90 {
		t.Fatalf("ledger starved: %v", seen)
	}
	if seen["scout"] < 200 {
		t.Fatalf("scout starved: %v", seen)
	}
}

func TestQueue_StartsNextFlushWithTheNextModule(t *testing.T) {
	q := newQueue([]string{"a", "b", "c"})
	for i := 0; i < 3; i++ {
		for _, m := range []string{"a", "b", "c"} {
			q.put(m, fmt.Sprint("ch", i), []byte("1"))
		}
	}
	var order []string
	for q.len() > 0 {
		for _, it := range q.take(1) {
			order = append(order, it.mod)
		}
	}
	if got := strings.Join(order, ""); got != "abcabcabc" {
		t.Fatalf("order %s", got)
	}
}

func TestQueue_UnknownModuleIsIgnored(t *testing.T) {
	q := newQueue([]string{"scout"})
	q.put("ghost", "x", []byte("1"))
	if q.len() != 0 {
		t.Fatal("queued for an unregistered module")
	}
}
