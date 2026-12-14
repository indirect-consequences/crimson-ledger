package module_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"crimsonledger/internal/apiclient"
	"crimsonledger/internal/config"
	"crimsonledger/internal/domain"
	"crimsonledger/internal/testkit"
	"crimsonledger/internal/ui/settings"
	"crimsonledger/internal/ui/window"
	"crimsonledger/shell"
	"crimsonledger/shell/shelltest"
	"crimsonledger/viewer/internal/app"
	"crimsonledger/viewer/module"
)

// Ledger: the shell module, written before the code (docs/plans/merge-apps.md M4):
//
//	ID "ledger"; Meta: title "Crimson Ledger", SVG-path icon, accent #rrggbb; the wiring registers Scout then Ledger.
//	Register(r):  app.RegisterModule(r, push = r.Push("update", json), spawn = r.Go): bindings become "ledger.<fn>".
//	Assets():     web.Assets() (shadow-root body, scoped CSS + page.KeyfieldCSS(), module JS) - passes CheckAssets.
//	Start(ctx):   app.SetBase(ctx); app.Connect() - polling starts here (not configured: no poller, status warn).
//	Show/Hide:    remember shown only. Never SetVisible / never pause: the poller keeps sweeping while hidden.
//	Stop(ctx):    app.Stop(ctx): cancel the loop and wait; twice is fine.
//	Status():     app.Health(): not_configured -> warn, connecting -> idle, ok -> ok, retrying -> warn,
//	              rejected / failed -> error.

type client struct {
	mu       sync.Mutex
	n        int
	err      error
	panicky  bool
	contacts []domain.SweepContact
}

func (c *client) Sweep(context.Context, apiclient.SweepParams) (apiclient.SweepResult, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.n++
	if c.panicky {
		panic("sweep exploded")
	}
	return apiclient.SweepResult{ServerTime: int64(c.n), Contacts: append([]domain.SweepContact(nil), c.contacts...)}, c.err
}
func (c *client) sweeps() int { c.mu.Lock(); defer c.mu.Unlock(); return c.n }
func (c *client) set(f func(c *client)) {
	c.mu.Lock()
	defer c.mu.Unlock()
	f(c)
}
func (c *client) Check(context.Context) error { return nil }
func (c *client) Players(context.Context, domain.Ruleset, string, int) ([]apiclient.PlayerSummary, error) {
	return nil, nil
}
func (c *client) Trail(context.Context, domain.Ruleset, string, apiclient.TrailParams) (apiclient.Trail, error) {
	return apiclient.Trail{}, nil
}
func (c *client) Bounty(context.Context, domain.Ruleset, int) ([]domain.KillTotal, error) {
	return nil, nil
}
func (c *client) Charts(context.Context) ([]domain.Chart, error) { return nil, nil }
func (c *client) Layers(context.Context, domain.Ruleset) ([]domain.LayerInfo, error) {
	return nil, nil
}

type backend struct{}

func (backend) Load() (settings.Form, string, error) {
	return settings.Form{Extra: map[string]string{}}, "", nil
}
func (backend) Save(settings.Form, string) error { return nil }
func (backend) File() string                     { return "viewer.json" }
func (backend) UserAgent() string                { return "test" }

type memStore struct{ cfg config.ShellConfig }

func (m *memStore) Load() (config.ShellConfig, error) { return m.cfg, nil }
func (m *memStore) Save(c config.ShellConfig) error   { m.cfg = c; return nil }

func fastSleep(ctx context.Context, _ time.Duration) error {
	t := time.NewTimer(2 * time.Millisecond)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

type rig struct {
	w      *window.FakeWindow
	s      *shell.Shell
	l      *module.Ledger
	c      *client
	scout  *shelltest.Fake
	cfgMu  sync.Mutex
	cfg    config.ViewerConfig
	logged strings.Builder
}

func newRig(t *testing.T, key string, tweak ...func(*app.Deps)) *rig {
	t.Helper()
	r := &rig{w: window.NewFake(), c: &client{}, scout: shelltest.Scout(), cfg: config.ViewerDefaults()}
	r.cfg.APIKey = key
	d := app.Deps{
		Backend:    backend{},
		LoadConfig: func() (config.ViewerConfig, error) { r.cfgMu.Lock(); defer r.cfgMu.Unlock(); return r.cfg, nil },
		SaveConfig: func(v config.ViewerConfig) error { r.cfgMu.Lock(); defer r.cfgMu.Unlock(); r.cfg = v; return nil },
		NewClient:  func(apiclient.Options) (app.Client, error) { return r.c, nil },
		Sleep:      fastSleep,
	}
	for _, f := range tweak {
		f(&d)
	}
	r.l = module.NewWithDeps(d)
	var mu sync.Mutex
	s, err := shell.New(r.w, shell.Options{Store: &memStore{cfg: config.ShellConfig{Version: 1, LastApp: "ledger"}}, FlushEvery: 5 * time.Millisecond, StatusEvery: time.Hour,
		Logf: func(f string, a ...any) { mu.Lock(); defer mu.Unlock(); r.logged.WriteString(f) }}, r.scout, r.l)
	if err != nil {
		t.Fatal(err)
	}
	r.s = s
	t.Cleanup(func() { _ = s.Stop(context.Background()) })
	return r
}

func (r *rig) status(id string) shell.Status {
	st, _ := r.s.State()
	for _, a := range st.Apps {
		if a.ID == id {
			return a.Status
		}
	}
	return ""
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	for i := 0; i < 500; i++ {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("timed out waiting for " + what)
}

func TestLedger_IDMetaAndRegistryOrder(t *testing.T) {
	r := newRig(t, "")
	if r.l.ID() != "ledger" {
		t.Fatal(r.l.ID())
	}
	m := r.l.Meta()
	if m.Title != "Crimson Ledger" || m.Description == "" || m.Icon == "" || len(m.Accent) != 7 {
		t.Fatalf("%+v", m)
	}
	st, _ := r.s.State()
	if len(st.Apps) != 2 || st.Apps[0].ID != "scout" || st.Apps[1].ID != "ledger" || st.Apps[1].Order != 1 {
		t.Fatalf("%+v", st.Apps)
	}
}

var wantBindings = []string{"connect", "copyTarget", "generateKey", "getAppearance", "getBounty", "getCharts", "getLayers", "getMap", "getTrail", "getView", "getWowStatus", "loadSettings",
	"resetAppearance", "revealKey", "saveAppearance", "saveSettings", "saveView", "search", "setRuleset", "testViewer"}

func TestLedger_BindingsArePrefixedAndAllUsedByThePage(t *testing.T) {
	r := newRig(t, "")
	if got := r.s.Bindings("ledger"); !slices.Equal(got, wantBindings) {
		t.Fatalf("bindings %v", got)
	}
	for _, b := range wantBindings {
		if !r.w.Has("ledger."+b) || r.w.Has(b) {
			t.Errorf("%s is not bound as ledger.%s only", b, b)
		}
	}
	if r.w.Has("ledger.setVisible") {
		t.Error("setVisible is bound: the merged app must never pause polling")
	}
	shelltest.CheckAssets(t, r.l.Assets(), r.s.Bindings("ledger"))
}

func TestLedger_AssetsCarryTheKeyfieldCSS(t *testing.T) {
	r := newRig(t, "")
	if !strings.Contains(r.l.Assets().CSS, ".keyfield") {
		t.Fatal("the key field would be unstyled inside the shadow root")
	}
}

func TestLedger_StartBeginsPolling(t *testing.T) {
	r := newRig(t, "k")
	if r.c.sweeps() != 0 {
		t.Fatal("swept before Start")
	}
	if err := r.s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "a sweep", func() bool { return r.c.sweeps() > 0 })
}

// NewWithSleep (M5 integration seam): the production module (viewer.json, real API client) whose poller waits
// through sleep instead of a real timer, so a whole-app test sees many sweeps in a second.
func TestLedger_NewWithSleep_UsesTheGivenWait(t *testing.T) {
	testkit.TempHome(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNotFound) }))
	defer srv.Close()
	c := config.ViewerDefaults()
	c.ServerURL, c.APIKey = srv.URL, "clk_v_abcd1234_"+strings.Repeat("A", 43)
	if err := config.Save("viewer.json", c); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	waits := 0
	l, err := module.NewWithSleep(func(ctx context.Context, _ time.Duration) error {
		mu.Lock()
		waits++
		mu.Unlock()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Millisecond):
			return nil
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := shell.New(window.NewFake(), shell.Options{Store: &memStore{}}, shelltest.Scout(), l); err != nil {
		t.Fatal(err)
	}
	_ = l.Start(context.Background())
	defer func() { _ = l.Stop(context.Background()) }()
	waitFor(t, "several waits through the seam", func() bool { mu.Lock(); defer mu.Unlock(); return waits >= 3 })
}

func TestLedger_StopIsIdempotentAndEndsPolling(t *testing.T) {
	r := newRig(t, "k")
	ctx := context.Background()
	if err := r.l.Start(ctx); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "a sweep", func() bool { return r.c.sweeps() > 0 })
	if err := r.l.Stop(ctx); err != nil {
		t.Fatal(err)
	}
	n := r.c.sweeps()
	time.Sleep(20 * time.Millisecond)
	if r.c.sweeps() != n {
		t.Fatal("still sweeping after Stop")
	}
	if err := r.l.Stop(ctx); err != nil {
		t.Fatal("second Stop:", err)
	}
	if err := r.l.Stop(ctx); err != nil {
		t.Fatal("third Stop:", err)
	}
}

func TestLedger_HiddenKeepsSweepingAndPushingUpdates(t *testing.T) {
	r := newRig(t, "k")
	if _, err := r.s.State(); err != nil { // the page booted: pushes may flow
		t.Fatal(err)
	}
	if err := r.s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := r.s.Select("scout"); err != nil { // Ledger hidden
		t.Fatal(err)
	}
	n := r.c.sweeps()
	evals := len(r.w.EvalCalls())
	r.c.set(func(c *client) { c.contacts = []domain.SweepContact{{GUID: "Player-1-0A0B", Name: "Hidden Update"}} })
	waitFor(t, "sweeps while hidden", func() bool { return r.c.sweeps() >= n+3 })
	waitFor(t, "a pushed update while hidden", func() bool {
		for _, js := range r.w.EvalCalls()[evals:] {
			if strings.Contains(js, `window.__shell.push("ledger","update",`) && strings.Contains(js, "Hidden Update") {
				return true
			}
		}
		return false
	})
	if err := r.s.Select("ledger"); err != nil {
		t.Fatal(err)
	}
	m := r.c.sweeps()
	waitFor(t, "sweeps after show", func() bool { return r.c.sweeps() > m })
}

func TestLedger_StatusMapping(t *testing.T) {
	r := newRig(t, "")
	_ = r.s.Start(context.Background())
	if s := r.status("ledger"); s != shell.StatusWarn {
		t.Fatalf("not configured: %q", s)
	}

	r = newRig(t, "k")
	_ = r.s.Start(context.Background())
	waitFor(t, "ok", func() bool { return r.status("ledger") == shell.StatusOK })
	r.c.set(func(c *client) { c.err = errors.New("down") })
	waitFor(t, "warn on backoff", func() bool { return r.status("ledger") == shell.StatusWarn })
	r.c.set(func(c *client) { c.err = &apiclient.APIError{Status: 401, Code: "unauthorized"} })
	waitFor(t, "error on a rejected key", func() bool { return r.status("ledger") == shell.StatusError })

	r = newRig(t, "k", func(d *app.Deps) {
		d.NewClient = func(apiclient.Options) (app.Client, error) { return nil, errors.New("bad address") }
	})
	_ = r.s.Start(context.Background())
	if s := r.status("ledger"); s != shell.StatusError {
		t.Fatalf("client could not be built: %q", s)
	}
}

func TestLedger_PanicsAreIsolated(t *testing.T) {
	r := newRig(t, "k", func(d *app.Deps) {
		load := d.LoadConfig
		d.LoadConfig = func() (config.ViewerConfig, error) {
			c, err := load()
			if c.ServerURL == "boom" {
				panic("config exploded")
			}
			return c, err
		}
	})
	r.c.set(func(c *client) { c.panicky = true })
	if err := r.s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	// The poll loop panics inside r.Go: only Ledger turns Error, the process and Scout go on.
	waitFor(t, "ledger error", func() bool { return r.status("ledger") == shell.StatusError })
	if s := r.status("scout"); s != shell.StatusOK {
		t.Fatalf("scout %q", s)
	}
	// A binding that panics answers with an error instead of killing the window.
	r.cfgMu.Lock()
	r.cfg.ServerURL = "boom"
	r.cfgMu.Unlock()
	if _, err := r.w.Call("ledger.getView"); err == nil {
		t.Fatal("panicking binding returned no error")
	}
	if got, err := r.w.Call("scout.ping", "x"); err != nil || got != "pong:scout:x" {
		t.Fatalf("scout binding after ledger panic: %v %v", got, err)
	}
}
