package sqlitestore

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"crimsonledger/internal/store"
)

func rec(id string, sc store.Scope, at time.Time) store.KeyRecord {
	return store.KeyRecord{ID: id, Scope: sc, Label: "l-" + id, Hash: []byte("h-" + id), CreatedAt: at}
}

func TestRotate_LimitsPerIPAndScope_MovesOldKeyToHistory(t *testing.T) {
	s := newTestStore(t, nil)
	t.Cleanup(func() { _ = s.Close() })
	ks, ctx, now := s.Keys(), context.Background(), time.UnixMilli(1731800000000)
	if err := ks.Put(ctx, rec("oldkey01", store.ScopeView, now.Add(-time.Hour))); err != nil {
		t.Fatal(err)
	}
	in := store.RotateInput{New: rec("newkey01", store.ScopeView, now), OldID: "oldkey01", IPHash: "ip1", Now: now, Window: 24 * time.Hour}
	if err := ks.Rotate(ctx, in); err != nil {
		t.Fatalf("first rotate: %v", err)
	}
	if _, err := ks.Get(ctx, "oldkey01"); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("old key must be gone, got %v", err)
	}
	if _, err := ks.Get(ctx, "newkey01"); err != nil {
		t.Fatalf("new key missing: %v", err)
	}
	h, err := ks.History(ctx)
	if err != nil || len(h) != 1 || h[0].KeyID != "oldkey01" || h[0].ReplacedBy != "newkey01" || !h[0].RevokedAt.Equal(now) || h[0].CreatedAt.IsZero() {
		t.Fatalf("history %+v %v", h, err)
	}

	again := store.RotateInput{New: rec("newkey02", store.ScopeView, now), OldID: "newkey01", IPHash: "ip1", Now: now.Add(time.Hour), Window: 24 * time.Hour}
	var limited *store.RateLimitedError
	if err := ks.Rotate(ctx, again); !errors.As(err, &limited) || !limited.Next.Equal(now.Add(24*time.Hour)) {
		t.Fatalf("want rate limit until %v, got %v", now.Add(24*time.Hour), err)
	}
	if _, err := ks.Get(ctx, "newkey01"); err != nil {
		t.Fatalf("a refused rotation must not revoke: %v", err)
	}
	if _, err := ks.Get(ctx, "newkey02"); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("a refused rotation must not create: %v", err)
	}
	for name, in := range map[string]store.RotateInput{
		"other scope": {New: rec("ingest01", store.ScopeIngest, now), IPHash: "ip1", Now: now, Window: 24 * time.Hour},
		"other ip":    {New: rec("otherip1", store.ScopeView, now), IPHash: "ip2", Now: now, Window: 24 * time.Hour},
	} {
		if err := ks.Rotate(ctx, in); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	again.Now = now.Add(24*time.Hour + time.Second)
	if err := ks.Rotate(ctx, again); err != nil {
		t.Errorf("after the window: %v", err)
	}
}

func TestRotate_ConcurrentCallsHaveExactlyOneWinner(t *testing.T) {
	s := newTestStore(t, nil)
	t.Cleanup(func() { _ = s.Close() })
	ks, ctx, now := s.Keys(), context.Background(), time.UnixMilli(1731800000000)
	var wg sync.WaitGroup
	var mu sync.Mutex
	won := 0
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			err := ks.Rotate(ctx, store.RotateInput{New: rec(fmt.Sprintf("race%04d", i), store.ScopeView, now), IPHash: "same", Now: now, Window: 24 * time.Hour})
			if err == nil {
				mu.Lock()
				won++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if won != 1 {
		t.Fatalf("%d winners, want exactly 1", won)
	}
}
