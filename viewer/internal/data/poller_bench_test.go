package data

import (
	"context"
	"testing"
	"time"

	"crimsonledger/internal/apiclient"
)

// BenchmarkPollerSweep measures one poll cycle (sweep, publish, wait) with a fake client and no real sleep.
func BenchmarkPollerSweep(b *testing.B) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	n := 0
	p := New(Options{
		Client:   &fakeSweeper{steps: []func() (apiclient.SweepResult, error){ok(false)}},
		Params:   func() apiclient.SweepParams { return apiclient.SweepParams{} },
		Interval: MinInterval,
		Publish:  func(Update) {},
		Jitter:   func() float64 { return 0.5 },
		Sleep: func(c context.Context, _ time.Duration) error {
			n++
			if n >= b.N {
				cancel()
			}
			return c.Err()
		},
	})
	b.ResetTimer()
	p.Run(ctx)
}
