package shell

import "sync"

// queue is the coalescing, round-robin outbound queue: latest value wins per (module, channel), a channel keeps the
// position of its first pending push, and take serves one item per module in turn so a busy module cannot starve
// another. Memory is bounded by the number of distinct channels, not by the push rate.
type queue struct {
	mu     sync.Mutex
	mods   []*modQueue
	byID   map[string]*modQueue
	cursor int
}

type modQueue struct {
	id     string
	order  []string
	latest map[string][]byte
}

type outItem struct {
	mod, channel string
	raw          []byte
}

func newQueue(ids []string) *queue {
	q := &queue{byID: map[string]*modQueue{}}
	for _, id := range ids {
		m := &modQueue{id: id, latest: map[string][]byte{}}
		q.mods = append(q.mods, m)
		q.byID[id] = m
	}
	return q
}

// put stores raw as the latest value of mod's channel. Pushes for unknown modules are dropped.
func (q *queue) put(mod, channel string, raw []byte) {
	q.mu.Lock()
	defer q.mu.Unlock()
	m := q.byID[mod]
	if m == nil {
		return
	}
	if _, pending := m.latest[channel]; !pending {
		m.order = append(m.order, channel)
	}
	m.latest[channel] = raw
}

// take removes up to max items, one per module in turn, starting with the module after the last one served.
func (q *queue) take(max int) []outItem {
	q.mu.Lock()
	defer q.mu.Unlock()
	n := len(q.mods)
	var out []outItem
	for i, idle := q.cursor, 0; n > 0 && len(out) < max && idle < n; i = (i + 1) % n {
		m := q.mods[i]
		q.cursor = (i + 1) % n
		if len(m.order) == 0 {
			idle++
			continue
		}
		ch := m.order[0]
		m.order = m.order[1:]
		out = append(out, outItem{mod: m.id, channel: ch, raw: m.latest[ch]})
		delete(m.latest, ch)
		idle = 0
	}
	return out
}

// len is the number of pending items.
func (q *queue) len() int {
	q.mu.Lock()
	defer q.mu.Unlock()
	n := 0
	for _, m := range q.mods {
		n += len(m.order)
	}
	return n
}
