package app

import (
	"context"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"crimsonledger/internal/apiclient"
	"crimsonledger/internal/config"
	"crimsonledger/internal/domain"
	"crimsonledger/internal/ui/settings"
	"crimsonledger/internal/ui/window"
	"crimsonledger/logger/internal/pipeline"
)

const canaryKey = "clk_i_abcd1234_CANARYCANARYCANARYCANARY"

type idleSource struct{}

func (idleSource) Run(ctx context.Context, _ func(string)) error { <-ctx.Done(); return ctx.Err() }

type fakeClient struct {
	checkErr error
	posts    int
}

func (f *fakeClient) Check(context.Context) error { return f.checkErr }
func (f *fakeClient) PostPing(context.Context, domain.Ping) (apiclient.PingResult, error) {
	f.posts++
	return apiclient.PingResult{Accepted: true}, nil
}

type fakeBackend struct{ saved settings.Form }

func (b *fakeBackend) Load() (settings.Form, string, error) {
	return settings.Form{ServerURL: "https://x.example", Extra: map[string]string{}}, canaryKey, nil
}
func (b *fakeBackend) Save(f settings.Form, _ string) error { b.saved = f; return nil }
func (b *fakeBackend) File() string                         { return "~/.crimson-ledger/logger.json" }
func (b *fakeBackend) UserAgent() string                    { return "test" }

func newApp(t *testing.T, cfg config.LoggerConfig, client *fakeClient) *App {
	t.Helper()
	return New(Deps{
		Backend:    &fakeBackend{},
		LoadConfig: func() (config.LoggerConfig, error) { return cfg, nil },
		NewClient:  func(apiclient.Options) (Client, error) { return client, nil },
		NewSource:  func(string, bool, func(string)) pipeline.Source { return idleSource{} },
		OutboxDir:  func() (string, error) { return filepath.Join(t.TempDir(), "outbox"), nil },
		Discover:   func() string { return "" },
		Now:        func() time.Time { return time.Date(2026, 11, 17, 12, 0, 0, 0, time.UTC) },
	})
}

func goodConfig(t *testing.T) config.LoggerConfig {
	c := config.LoggerDefaults()
	c.ServerURL, c.APIKey, c.LogsDir = "https://x.example", canaryKey, t.TempDir()
	return c
}

func TestApp_StartStop_StateMachine(t *testing.T) {
	a := newApp(t, goodConfig(t), &fakeClient{})
	if st, _ := a.Status(); st.State != StateIdle || st.Running {
		t.Fatalf("initial = %+v", st)
	}
	if res, _ := a.Start(); !res.OK {
		t.Fatalf("start: %+v", res)
	}
	if st, _ := a.Status(); st.State != StateWatching || !st.Running {
		t.Fatalf("after start = %+v", st)
	}
	if res, _ := a.Stop(); !res.OK {
		t.Fatalf("stop: %+v", res)
	}
	if st, _ := a.Status(); st.State != StatePaused || st.Running {
		t.Fatalf("after stop = %+v", st)
	}
}

func TestApp_Start_Refusals(t *testing.T) {
	tests := []struct {
		name  string
		mod   func(c *config.LoggerConfig)
		check error
		want  State
		text  string
	}{
		{"no logs folder anywhere", func(c *config.LoggerConfig) { c.LogsDir = "" }, nil, StateIdle, "Choose the folder"},
		{"folder missing", func(c *config.LoggerConfig) { c.LogsDir = "/nonexistent/zzz" }, nil, StateIdle, "not a folder"},
		{"key rejected at connect", func(*config.LoggerConfig) {}, &apiclient.APIError{Status: http.StatusUnauthorized, Code: "unauthorized"}, StateError, "API key rejected"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			cfg := goodConfig(t)
			tc.mod(&cfg)
			a := newApp(t, cfg, &fakeClient{checkErr: tc.check})
			res, _ := a.Start()
			st, _ := a.Status()
			if res.OK || st.State != tc.want || st.Running || !strings.Contains(res.Message, tc.text) {
				t.Errorf("res=%+v st=%+v", res, st)
			}
		})
	}
}

func TestApp_Start_ServerDownIsNotFatal(t *testing.T) {
	a := newApp(t, goodConfig(t), &fakeClient{checkErr: fmt.Errorf("connection refused")})
	if res, _ := a.Start(); !res.OK {
		t.Fatalf("start refused: %+v", res)
	}
	defer func() { _, _ = a.Stop() }()
	if st, _ := a.Status(); !strings.Contains(strings.Join(st.Activity, "\n"), "keep trying") {
		t.Errorf("activity = %v", st.Activity)
	}
}

func TestApp_ActivityIsBoundedAndNeverHoldsTheKey(t *testing.T) {
	a := newApp(t, goodConfig(t), &fakeClient{})
	for i := 0; i < 80; i++ {
		a.Log(fmt.Sprintf("line %d key %s", i, canaryKey))
	}
	st, _ := a.Status()
	if len(st.Activity) != maxActivity {
		t.Errorf("activity = %d lines, want %d", len(st.Activity), maxActivity)
	}
	if strings.Contains(strings.Join(st.Activity, "\n"), canaryKey) {
		t.Error("activity contains the key")
	}
}

func TestApp_Bindings(t *testing.T) {
	a := newApp(t, goodConfig(t), &fakeClient{})
	w := window.NewFake()
	if err := a.Register(w); err != nil {
		t.Fatal(err)
	}
	for _, n := range []string{"loadSettings", "saveSettings", "revealKey", "testConnection", "start", "stop", "getStatus", "pickFolder", "defaultLogsDir"} {
		if !w.Has(n) {
			t.Errorf("%s is not bound", n)
		}
	}
	v, err := w.Call("loadSettings")
	if err != nil {
		t.Fatal(err)
	}
	if view := v.(settings.View); !view.HasKey || strings.Contains(fmt.Sprintf("%+v", view), canaryKey) {
		t.Errorf("settings view leaks the key or lacks the flag: %+v", view)
	}
	if k, _ := w.Call("revealKey"); k != canaryKey {
		t.Errorf("revealKey = %v", k)
	}
	st, _ := w.Call("getStatus")
	if strings.Contains(fmt.Sprintf("%+v", st), canaryKey) {
		t.Error("status leaks the key")
	}
}

func TestDiscoverLogsDir(t *testing.T) {
	tests := []struct {
		goos, home string
		exists     []string
		want       string
	}{
		{"linux", "/home/u", []string{"/home/u/Games/World of Warcraft/_forever_/Logs"}, "/home/u/Games/World of Warcraft/_forever_/Logs"},
		{"darwin", "/Users/u", []string{"/Applications/World of Warcraft/_forever_/Logs"}, "/Applications/World of Warcraft/_forever_/Logs"},
		{"windows", `C:\Users\u`, []string{`C:\Program Files (x86)\World of Warcraft\_forever_\Logs`}, `C:\Program Files (x86)\World of Warcraft\_forever_\Logs`},
		{"linux", "/home/u", nil, ""},
	}
	for _, tc := range tests {
		t.Run(tc.goos+"/"+tc.want, func(t *testing.T) {
			got := DiscoverLogsDir(tc.goos, tc.home, func(p string) bool {
				for _, e := range tc.exists {
					if e == filepath.FromSlash(p) || e == p {
						return true
					}
				}
				return false
			})
			if got != tc.want && filepath.ToSlash(got) != filepath.ToSlash(tc.want) {
				t.Errorf("got %q, want %q", got, tc.want)
			}
		})
	}
}

// AutoStartWanted (used by the shell module's Start since M5; the old window's AutoStart is gone): only when
// logger.json asks for it and a key is set.
func TestApp_AutoStartWanted(t *testing.T) {
	for _, tc := range []struct {
		auto bool
		key  string
		want bool
	}{{true, canaryKey, true}, {false, canaryKey, false}, {true, "", false}} {
		cfg := goodConfig(t)
		cfg.AutoStartUpload, cfg.APIKey = tc.auto, tc.key
		if got := newApp(t, cfg, &fakeClient{}).AutoStartWanted(); got != tc.want {
			t.Errorf("auto=%v key=%q: %v", tc.auto, tc.key, got)
		}
	}
}

// NeedsSetup (for the shell tile's warn dot): true only when a start was refused for missing or bad settings
// (Idle with a setup reason). Never started (Idle, first hint), Paused, running and Error are not "needs setup".
func TestStatus_NeedsSetup(t *testing.T) {
	fresh := newApp(t, goodConfig(t), &fakeClient{})
	if st, _ := fresh.Status(); st.NeedsSetup() {
		t.Error("a never-started scout is not a setup problem")
	}
	cfg := goodConfig(t)
	cfg.LogsDir = "/nonexistent/zzz"
	refused := newApp(t, cfg, &fakeClient{})
	_, _ = refused.Start()
	if st, _ := refused.Status(); !st.NeedsSetup() {
		t.Errorf("refused start = %+v, want NeedsSetup", st)
	}
	for _, st := range []Status{{State: StatePaused, Reason: msgStopped}, {State: StateWatching}, {State: StateError, Reason: msgKeyRejected}} {
		if st.NeedsSetup() {
			t.Errorf("%+v reports NeedsSetup", st)
		}
	}
}
