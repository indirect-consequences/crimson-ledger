package apiserver

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type selfKeyBody struct {
	KeyID, Key, Scope        string
	CreatedAt, NextAllowedAt int64
}

func selfKey(t *testing.T, hn *harness, auth, remote, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest("POST", "/v1/keys/self", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if auth != "" {
		req.Header.Set("Authorization", "Bearer "+auth)
	}
	req.RemoteAddr = remote
	rec := httptest.NewRecorder()
	hn.h.ServeHTTP(rec, req)
	return rec
}

func TestSelfKey_DisabledByDefault(t *testing.T) {
	hn := newHarness(t, nil)
	rec := selfKey(t, hn, "", "198.51.100.1:1", `{"scope":"view"}`)
	if rec.Code != http.StatusForbidden || decodeErr(t, rec).Error.Code != codeSelfKeysDisabled {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
}

func TestSelfKey_OnePerDayPerIPAndScope_OldKeyRevokedAndKeptInHistory(t *testing.T) {
	hn := newHarness(t, func(o *Options) { o.SelfKeys = true })
	old := hn.tokens["view"]
	rec := selfKey(t, hn, old, "198.51.100.1:1", `{"scope":"view","label":"my laptop"}`)
	if rec.Code != http.StatusCreated {
		t.Fatalf("first call: %d %s", rec.Code, rec.Body)
	}
	var got selfKeyBody
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || !strings.HasPrefix(got.Key, "clk_v_") || got.Scope != "view" {
		t.Fatalf("body %s: %v", rec.Body, err)
	}
	if want := hn.clock.Now().Add(24 * time.Hour).UnixMilli(); got.NextAllowedAt != want {
		t.Errorf("nextAllowedAt %d want %d", got.NextAllowedAt, want)
	}
	if r := hn.do("GET", "/v1/sweep", "Bearer "+old, "", nil); r.Code != http.StatusUnauthorized {
		t.Errorf("the replaced key still works: %d", r.Code)
	}
	if r := hn.do("GET", "/v1/charts", "Bearer "+got.Key, "", nil); r.Code == http.StatusUnauthorized {
		t.Errorf("the new key was refused")
	}
	h, _ := hn.keys.History(nil)
	if len(h) != 1 || h[0].ReplacedBy != got.KeyID || h[0].RevokedAt.IsZero() || h[0].RevokedBy != "self-rotation" {
		t.Fatalf("history %+v", h)
	}
	if strings.Contains(h[0].IPHash, "198.51.100.1") || h[0].IPHash == "" {
		t.Errorf("history must hold a hash, not the address: %q", h[0].IPHash)
	}

	// Same address, same scope, same day: refused with when to come back.
	rec = selfKey(t, hn, got.Key, "198.51.100.1:2", `{"scope":"view"}`)
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" || !strings.Contains(rec.Body.String(), codeKeyRateLimited) {
		t.Fatalf("second call: %d %s", rec.Code, rec.Body)
	}
	if r := hn.do("GET", "/v1/charts", "Bearer "+got.Key, "", nil); r.Code == http.StatusUnauthorized {
		t.Errorf("a refused request must not revoke the current key")
	}
	// Another scope and another address are independent.
	if rec = selfKey(t, hn, "", "198.51.100.1:3", `{"scope":"ingest"}`); rec.Code != http.StatusCreated {
		t.Errorf("other scope: %d %s", rec.Code, rec.Body)
	}
	if rec = selfKey(t, hn, "", "198.51.100.9:3", `{"scope":"view"}`); rec.Code != http.StatusCreated {
		t.Errorf("other ip: %d %s", rec.Code, rec.Body)
	}
	// A day later the first address may rotate again.
	hn.clock.t = hn.clock.t.Add(24*time.Hour + time.Second)
	if rec = selfKey(t, hn, got.Key, "198.51.100.1:4", `{"scope":"view"}`); rec.Code != http.StatusCreated {
		t.Errorf("after a day: %d %s", rec.Code, rec.Body)
	}
}

func TestSelfKey_RejectsBadInput(t *testing.T) {
	hn := newHarness(t, func(o *Options) { o.SelfKeys = true })
	for name, tc := range map[string]struct {
		auth, body string
		want       int
	}{
		"bad scope":       {"", `{"scope":"admin"}`, 400},
		"unknown field":   {"", `{"scope":"view","replaces":"abc"}`, 400},
		"not json":        {"", `nope`, 400},
		"wrong key":       {"clk_v_aaaaaaaa_" + strings.Repeat("A", 43), `{"scope":"view"}`, 401},
		"wrong scope key": {hn.tokens["ingest"], `{"scope":"view"}`, 403},
	} {
		if rec := selfKey(t, hn, tc.auth, "203.0.113.5:1", tc.body); rec.Code != tc.want {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body)
		}
	}
	if len(hn.keys.limits) != 0 {
		t.Errorf("a rejected request must not use up the daily allowance: %v", hn.keys.limits)
	}
}

func TestCleanLabel(t *testing.T) {
	if cleanLabel("") != "self" || cleanLabel("a<b>\x00c") != "abc" || len(cleanLabel(strings.Repeat("x", 99))) != 32 {
		t.Fatal("cleanLabel")
	}
}
