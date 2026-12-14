package module

import (
	"context"
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"crimsonledger/internal/apiclient"
	"crimsonledger/internal/config"
	"crimsonledger/internal/domain"
	"crimsonledger/internal/ui/settings"
	"crimsonledger/internal/ui/window"
	"crimsonledger/logger/internal/app"
	"crimsonledger/logger/internal/pipeline"
	"crimsonledger/shell"
	"crimsonledger/shell/shelltest"
)

// Scout as a shell.Module, validated on paper before the code:
//
//	New() = newModule(app.RealDeps()); newModule(d) wraps app.New(d)
//	ID() "scout"; Meta() title "Crimson Scout", accent #rrggbb, icon = SVG path data
//	Register(r): app.Register through an adapter whose Bind/BindAsync go to r (the shell adds "scout.");
//	             the app's nine page functions become scout.<name>; nothing is bound without the prefix
//	Assets(): logger/web.Assets() (module contract: shadow body, shadow css incl. the key field css, function body js)
//	Start(ctx): if logger.json wants auto start (AutoStartUpload and a key): app.Start in a background goroutine
//	            (through r.Go when registered, so a panic only marks Scout Error); returns at once either way
//	Stop(ctx):  mark stopped; wait (bounded by ctx) for a pending auto start, then app.Stop; twice is fine
//	Show/Hide:  record visibility only; never touch the pipeline
//	Status():   app.Status() mapped:
//	              watching -> ok; uploading, connecting -> busy; error -> error
//	              idle with NeedsSetup (a start was refused for settings) -> warn; idle / paused otherwise -> idle

const canaryKey = "clk_i_abcd1234_CANARYCANARYCANARYCANARY"

type fakeBackend struct{}

func (fakeBackend) Load() (settings.Form, string, error) {
	return settings.Form{ServerURL: "https://x.example", Extra: map[string]string{}}, canaryKey, nil
}
func (fakeBackend) Save(settings.Form, string) error { return nil }
func (fakeBackend) File() string                     { return "~/.crimson-ledger/logger.json" }
func (fakeBackend) UserAgent() string                { return "test" }

// client: Check waits for release when it is set (a dead server address), then accepts everything.
type client struct{ release chan struct{} }

func (c *client) Check(context.Context) error {
	if c.release != nil {
		<-c.release
	}
	return nil
}
func (c *client) PostPing(context.Context, domain.Ping) (apiclient.PingResult, error) {
	return apiclient.PingResult{Accepted: true}, nil
}

// feedSource emits the lines sent on feed; the first one also reports a log file (the app turns Uploading).
type feedSource struct {
	feed   chan string
	onFile func(string)
}

func (s *feedSource) Run(ctx context.Context, emit func(string)) error {
	first := true
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case l := <-s.feed:
			if first && s.onFile != nil {
				s.onFile("WoWCombatLog.txt")
				first = false
			}
			emit(l)
		}
	}
}

type harness struct {
	cfg  config.LoggerConfig
	cl   *client
	feed chan string
	pick func() (string, error)
}

func goodConfig(t *testing.T) config.LoggerConfig {
	c := config.LoggerDefaults()
	c.ServerURL, c.APIKey, c.LogsDir = "https://x.example", canaryKey, t.TempDir()
	return c
}

func (h *harness) deps(t *testing.T) app.Deps {
	return app.Deps{
		Backend:    fakeBackend{},
		LoadConfig: func() (config.LoggerConfig, error) { return h.cfg, nil },
		NewClient:  func(apiclient.Options) (app.Client, error) { return h.cl, nil },
		NewSource: func(_ string, _ bool, onFile func(string)) pipeline.Source {
			return &feedSource{feed: h.feed, onFile: onFile}
		},
		OutboxDir: func() (string, error) { return filepath.Join(t.TempDir(), "outbox"), nil },
		Discover:  func() string { return "" },
		Pick:      h.pick,
		Now:       time.Now,
	}
}

func newHarness(t *testing.T, autoStart bool) *harness {
	cfg := goodConfig(t)
	cfg.AutoStartUpload = autoStart
	return &harness{cfg: cfg, cl: &client{}, feed: make(chan string, 16)}
}

func (h *harness) module(t *testing.T) *Module {
	m := newModule(h.deps(t))
	t.Cleanup(func() { _ = m.Stop(context.Background()) })
	return m
}

type logBuf struct {
	mu sync.Mutex
	b  strings.Builder
}

func (l *logBuf) logf(f string, a ...any) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.b.WriteString(f + "\n")
}

// inShell mounts the real Scout module and a fake Ledger in a real Shell on a FakeWindow.
func inShell(t *testing.T, m *Module, every time.Duration) (*shell.Shell, *window.FakeWindow, *shelltest.Fake) {
	t.Helper()
	w := window.NewFake()
	ledger := shelltest.Ledger()
	s, err := shell.New(w, shell.Options{Store: memStore{}, FlushEvery: every, StatusEvery: every, Logf: (&logBuf{}).logf}, m, ledger)
	if err != nil {
		t.Fatal(err)
	}
	return s, w, ledger
}

type memStore struct{}

func (memStore) Load() (config.ShellConfig, error) { return config.ShellDefaults(), nil }
func (memStore) Save(config.ShellConfig) error     { return nil }

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(3 * time.Second); time.Now().Before(end); time.Sleep(2 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("timed out waiting for %s", what)
}

func appStatus(t *testing.T, m *Module) app.Status {
	t.Helper()
	st, err := m.app.Status()
	if err != nil {
		t.Fatal(err)
	}
	return st
}

func statusOf(st shell.State, id string) shell.Status {
	for _, a := range st.Apps {
		if a.ID == id {
			return a.Status
		}
	}
	return ""
}

// --- identity

func TestIdentity_IDMetaAndRegistryOrder(t *testing.T) {
	m := newHarness(t, false).module(t)
	if m.ID() != "scout" || m.ID() != shell.DefaultApp {
		t.Fatalf("id %q", m.ID())
	}
	meta := m.Meta()
	if meta.Title != "Crimson Scout" || meta.Description == "" || meta.Icon == "" || meta.Accent == "" {
		t.Fatalf("meta %+v", meta)
	}
	s, _, _ := inShell(t, m, time.Hour) // New validates the accent and the icon path
	st, err := s.State()
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Apps) != 2 || st.Apps[0].ID != "scout" || st.Apps[1].ID != "ledger" || st.Selected != "scout" {
		t.Fatalf("state %+v", st)
	}
}

func TestNew_UsesTheRealDeps(t *testing.T) {
	if New() == nil || New().app == nil {
		t.Fatal("New returned no app")
	}
}

// --- bindings

var pageFuncs = []string{"defaultLogsDir", "generateKey", "getStatus", "loadSettings", "pickFolder", "revealKey", "saveSettings", "start", "stop", "testConnection"}

func TestBindings_ArePrefixedScout(t *testing.T) {
	m := newHarness(t, false).module(t)
	s, w, _ := inShell(t, m, time.Hour)
	if got := s.Bindings("scout"); !reflect.DeepEqual(got, pageFuncs) {
		t.Fatalf("bindings %v", got)
	}
	for _, n := range pageFuncs {
		if !w.Has("scout."+n) || w.Has(n) {
			t.Errorf("%s: prefixed bound %v, bare bound %v", n, w.Has("scout."+n), w.Has(n))
		}
	}
	v, err := w.Call("scout.getStatus")
	if err != nil {
		t.Fatal(err)
	}
	if v.(app.Status).State != app.StateIdle {
		t.Fatalf("status %+v", v)
	}
}

func TestAssets_FollowTheModulePageRules(t *testing.T) {
	m := newHarness(t, false).module(t)
	s, _, _ := inShell(t, m, time.Hour)
	a := m.Assets()
	shelltest.CheckAssets(t, a, s.Bindings("scout"))
	if !strings.Contains(a.CSS, ".keyfield") {
		t.Error("the key field css must be inside the shadow root")
	}
	if !strings.Contains(a.CSS, "max-width:720px") {
		t.Error("scout's form is not limited to 720px")
	}
}

// --- lifecycle

func TestStart_AutoStartsOnlyWhenConfigured(t *testing.T) {
	cases := []struct {
		name      string
		autoStart bool
		key       string
		want      bool
	}{
		{"auto start on, key set", true, canaryKey, true},
		{"auto start off", false, canaryKey, false},
		{"auto start on, no key", true, "", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := newHarness(t, tc.autoStart)
			h.cfg.APIKey = tc.key
			m := h.module(t)
			if err := m.Start(context.Background()); err != nil {
				t.Fatal(err)
			}
			if tc.want {
				eventually(t, "running", func() bool { return appStatus(t, m).Running })
				return
			}
			time.Sleep(50 * time.Millisecond)
			if appStatus(t, m).Running {
				t.Fatal("started although not configured")
			}
		})
	}
}

func TestStart_NeverWaitsForTheServer(t *testing.T) {
	h := newHarness(t, true)
	h.cl.release = make(chan struct{})
	defer close(h.cl.release)
	m := h.module(t)
	done := make(chan error, 1)
	go func() { done <- m.Start(context.Background()) }()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Start waited for the server check")
	}
	eventually(t, "connecting", func() bool { return appStatus(t, m).State == app.StateConnecting })
}

func TestStop_IsIdempotent(t *testing.T) {
	m := newHarness(t, false).module(t)
	if err := m.Stop(context.Background()); err != nil {
		t.Fatalf("stop before start: %v", err)
	}
	h := newHarness(t, true)
	m = h.module(t)
	if err := m.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	eventually(t, "running", func() bool { return appStatus(t, m).Running })
	for i := 0; i < 2; i++ {
		if err := m.Stop(context.Background()); err != nil {
			t.Fatalf("stop %d: %v", i, err)
		}
		if st := appStatus(t, m); st.Running || st.State != app.StatePaused {
			t.Fatalf("stop %d: %+v", i, st)
		}
	}
}

func TestStop_WaitsForAPendingAutoStart(t *testing.T) {
	h := newHarness(t, true)
	h.cl.release = make(chan struct{})
	m := h.module(t)
	if err := m.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	eventually(t, "connecting", func() bool { return appStatus(t, m).State == app.StateConnecting })
	time.AfterFunc(30*time.Millisecond, func() { close(h.cl.release) })
	if err := m.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}
	if appStatus(t, m).Running {
		t.Fatal("the auto start finished after Stop and left the pipeline running")
	}
}

func TestStop_GivesUpOnAPendingAutoStartWhenCtxEnds(t *testing.T) {
	h := newHarness(t, true)
	h.cl.release = make(chan struct{})
	defer close(h.cl.release)
	m := h.module(t)
	if err := m.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	start := time.Now()
	err := m.Stop(ctx)
	if !errors.Is(err, context.DeadlineExceeded) || time.Since(start) > time.Second {
		t.Fatalf("err %v after %v", err, time.Since(start))
	}
}

// --- status

func TestStatus_MappingTable(t *testing.T) {
	refused := app.Status{State: app.StateIdle, Reason: "That folder does not exist or is not a folder."}
	if !refused.NeedsSetup() {
		t.Fatal("test row is not a refused start")
	}
	cases := []struct {
		in   app.Status
		want shell.Status
	}{
		{app.Status{State: app.StateIdle}, shell.StatusIdle},
		{app.Status{State: app.StatePaused, Reason: "Stopped."}, shell.StatusIdle},
		{refused, shell.StatusWarn},
		{app.Status{State: app.StateConnecting, Running: false}, shell.StatusBusy},
		{app.Status{State: app.StateWatching, Running: true}, shell.StatusOK},
		{app.Status{State: app.StateUploading, Running: true}, shell.StatusBusy},
		{app.Status{State: app.StateError, Reason: "API key rejected."}, shell.StatusError},
		{app.Status{State: "something new"}, shell.StatusIdle},
	}
	for _, tc := range cases {
		if got := mapStatus(tc.in); got != tc.want {
			t.Errorf("%+v -> %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestStatus_FollowsTheApp(t *testing.T) {
	h := newHarness(t, true)
	m := h.module(t)
	if m.Status() != shell.StatusIdle {
		t.Fatalf("before start %q", m.Status())
	}
	_ = m.Start(context.Background())
	eventually(t, "ok (watching)", func() bool { return m.Status() == shell.StatusOK })
	h.feed <- "a line"
	eventually(t, "busy (uploading)", func() bool { return m.Status() == shell.StatusBusy })
}

// --- hidden keeps working

func TestHidden_PipelineAndStatusPollKeepRunning(t *testing.T) {
	h := newHarness(t, true)
	m := h.module(t)
	s, w, _ := inShell(t, m, 5*time.Millisecond)
	if _, err := w.Call("shell.state"); err != nil { // the page booted: pushes and status updates flow
		t.Fatal(err)
	}
	if err := s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Stop(context.Background()) }()
	eventually(t, "watching", func() bool { return appStatus(t, m).State == app.StateWatching })
	if err := s.Select("ledger"); err != nil {
		t.Fatal(err)
	}
	if m.Visible() {
		t.Fatal("Hide was not called")
	}
	for i := 0; i < 5; i++ {
		h.feed <- "line while hidden"
	}
	eventually(t, "lines read while hidden", func() bool { return appStatus(t, m).Lines == 5 })
	if st := appStatus(t, m); !st.Running || st.State != app.StateUploading {
		t.Fatalf("hidden scout stopped working: %+v", st)
	}
	// the page's status poll is a binding call; it keeps answering while hidden
	v, err := w.Call("scout.getStatus")
	if err != nil || v.(app.Status).Lines != 5 {
		t.Fatalf("getStatus while hidden: %+v %v", v, err)
	}
	// and the shell's status loop still reports Scout's changes to the tile
	eventually(t, "busy dot while hidden", func() bool {
		for _, e := range w.EvalCalls() {
			if strings.Contains(e, `window.__shell.setStatus("scout","busy")`) {
				return true
			}
		}
		return false
	})
	_ = s.Select("scout")
	if !m.Visible() || appStatus(t, m).Lines != 5 || !appStatus(t, m).Running {
		t.Fatal("show changed the run")
	}
}

// --- isolation

func TestPanic_InAScoutBindingLeavesTheShellAndLedgerAlive(t *testing.T) {
	h := newHarness(t, false)
	h.pick = func() (string, error) { panic("folder dialog crashed") }
	m := h.module(t)
	s, w, _ := inShell(t, m, time.Hour)
	if _, err := w.Call("scout.pickFolder"); err == nil || strings.Contains(err.Error(), "crashed") {
		t.Fatalf("err = %v (want an error without the panic text)", err)
	}
	st, _ := s.State()
	if statusOf(st, "scout") != shell.StatusError || statusOf(st, "ledger") != shell.StatusOK {
		t.Fatalf("statuses %+v", st.Apps)
	}
	if v, err := w.Call("ledger.ping", "x"); err != nil || v != "pong:ledger:x" {
		t.Fatalf("ledger: %v %v", v, err)
	}
	if v, err := w.Call("scout.getStatus"); err != nil || v.(app.Status).State != app.StateIdle {
		t.Fatalf("scout's other bindings: %v %v", v, err)
	}
}
