package pipeline

import (
	"testing"
	"time"

	"crimsonledger/internal/domain"
	"crimsonledger/internal/logparse/clock"
	"crimsonledger/internal/logparse/parser"
)

// BenchmarkParseBatch feeds b.N log lines (alternating map and hit lines) through the parse and batch
// stages. Flush is left to the close of the input (ticker is an hour), so this measures parse + apply.
func BenchmarkParseBatch(b *testing.B) {
	p := New(Options{
		Clock: clock.NewFake(logTime), Rand: zeroRand(), Interval: time.Hour,
		Batch: BatcherOptions{Source: "test", Ruleset: "auto", MaxContacts: 200},
	})
	lines := make(chan string, channelSize)
	events := make(chan parser.Event, channelSize)
	pings := make(chan domain.Ping, channelSize)
	done := make(chan struct{})
	go p.parse(lines, events)
	go p.batch(events, pings)
	go func() {
		for range pings {
		}
		close(done)
	}()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if i%2 == 0 {
			lines <- mapLine
		} else {
			lines <- hitLine
		}
	}
	close(lines)
	<-done
}
