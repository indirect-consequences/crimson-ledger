package app

import (
	"context"
	"errors"
	"slices"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"crimsonledger/internal/apiclient"
	"crimsonledger/internal/config"
)

// Ledger: the app side of the shell module (docs/plans/merge-apps.md M4), written before the code:
//
//	RegisterModule(b, push, spawn): bind every function the module page calls (sync / async as in Register) on b,
//	                                which prefixes them; setVisible and testConnection are left out (the merged app
//	                                never pauses polling; the page tests with testViewer). publish -> push(json), never
//	                                Eval. The poll loop runs through spawn (the shell's panic-guarded r.Go).
//	SetBase(ctx):                   pollers started afterwards end when ctx ends (module Start passes its ctx).
//	Connect():                      same connection settings (server, key, CA file, interval) and the loop still runs
//	                                -> keep it, Wake it (sweep now); otherwise stop the old loop and start a new one.
//	Health():                       not_configured | failed | connecting | ok | retrying | rejected, cheap (no I/O).
//	Stop(ctx):                      cancel the loop and wait for it to return (or ctx); safe to call twice.
//	Deps.Sleep:                     optional poller sleep seam so tests can sweep fast.

type recBinder struct {
	mu          sync.Mutex
	sync, async []string
}

func (r *recBinder) Bind(n string, _ any) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.sync = append(r.sync, n)
	return nil
}
func (r *recBinder) BindAsync(n string, _ any) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.async = append(r.async, n)
	return nil
}

type pushes struct {
	mu  sync.Mutex
	raw []string
}

func (p *pushes) push(raw []byte) { p.mu.Lock(); p.raw = append(p.raw, string(raw)); p.mu.Unlock() }
func (p *pushes) all() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]string(nil), p.raw...)
}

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

type modRig struct {
	a       *App
	c       *fakeClient
	p       *pushes
	b       *recBinder
	clients int
	mu      sync.Mutex
	cfg     config.ViewerConfig
}

func newModApp(t *testing.T, cfg config.ViewerConfig) *modRig {
	t.Helper()
	r := &modRig{c: &fakeClient{}, p: &pushes{}, b: &recBinder{}, cfg: cfg}
	r.a = New(Deps{
		Backend:    fakeBackend{},
		LoadConfig: func() (config.ViewerConfig, error) { r.mu.Lock(); defer r.mu.Unlock(); return r.cfg, nil },
		SaveConfig: func(v config.ViewerConfig) error { r.mu.Lock(); defer r.mu.Unlock(); r.cfg = v; return nil },
		NewClient: func(apiclient.Options) (Client, error) {
			r.mu.Lock()
			defer r.mu.Unlock()
			r.clients++
			return r.c, nil
		},
		Sleep: fastSleep,
	})
	if err := r.a.RegisterModule(r.b, r.p.push, func(fn func()) { go fn() }); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = r.a.Stop(context.Background()) })
	return r
}

func (r *modRig) newClients() int { r.mu.Lock(); defer r.mu.Unlock(); return r.clients }

func sweeps(c *fakeClient) int {
	n := 0
	for _, s := range c.seen() {
		if s == "sweep" {
			n++
		}
	}
	return n
}

func TestRegisterModule_BindsWhatTheModulePageCalls(t *testing.T) {
	r := newModApp(t, cfgWithKey())
	sort.Strings(r.b.sync)
	sort.Strings(r.b.async)
	wantSync := []string{"connect", "copyTarget", "getAppearance", "getMap", "getView", "loadSettings", "resetAppearance", "revealKey",
		"saveAppearance", "saveSettings", "saveView", "setRuleset"}
	wantAsync := []string{"generateKey", "getBounty", "getCharts", "getLayers", "getTrail", "getWowStatus", "search", "testViewer"}
	if !slices.Equal(r.b.sync, wantSync) || !slices.Equal(r.b.async, wantAsync) {
		t.Fatalf("sync %v\nasync %v", r.b.sync, r.b.async)
	}
}

func TestRegisterModule_UpdatesArePushedAsJSON(t *testing.T) {
	r := newModApp(t, cfgWithKey())
	if res, _ := r.a.Connect(); !res.OK {
		t.Fatalf("%+v", res)
	}
	waitFor(t, func() bool { return len(r.p.all()) > 0 })
	got := r.p.all()[0]
	if !strings.HasPrefix(got, `{"state":"ok"`) || strings.Contains(got, "</script>") || strings.Contains(got, "__app") {
		t.Fatalf("push %s", got)
	}
}

func TestConnect_SameSettingsKeepsTheLoopAndSweepsNow(t *testing.T) {
	r := newModApp(t, cfgWithKey())
	_, _ = r.a.Connect()
	waitFor(t, func() bool { return sweeps(r.c) > 0 })
	_, _ = r.a.Connect()
	if n := r.newClients(); n != 1 {
		t.Fatalf("unchanged settings built %d clients, want 1", n)
	}
	r.mu.Lock()
	r.cfg.ServerURL = "https://other.example"
	r.mu.Unlock()
	_, _ = r.a.Connect()
	if n := r.newClients(); n != 2 {
		t.Fatalf("changed settings built %d clients, want 2", n)
	}
}

func TestSetBase_PollerEndsWithTheContext(t *testing.T) {
	r := newModApp(t, cfgWithKey())
	ctx, cancel := context.WithCancel(context.Background())
	r.a.SetBase(ctx)
	_, _ = r.a.Connect()
	waitFor(t, func() bool { return sweeps(r.c) > 0 })
	cancel()
	time.Sleep(30 * time.Millisecond)
	n := sweeps(r.c)
	time.Sleep(30 * time.Millisecond)
	if sweeps(r.c) != n {
		t.Fatal("still sweeping after the base context ended")
	}
}

func TestHealth_FollowsConfigAndPoller(t *testing.T) {
	r := newModApp(t, config.ViewerDefaults())
	if h := r.a.Health(); h != HealthNotConfigured {
		t.Fatalf("before connect %q", h)
	}
	_, _ = r.a.Connect()
	if h := r.a.Health(); h != HealthNotConfigured {
		t.Fatalf("no key %q", h)
	}

	r = newModApp(t, cfgWithKey())
	_, _ = r.a.Connect()
	waitFor(t, func() bool { return r.a.Health() == HealthOK })
	r.c.setErr(errors.New("down"))
	waitFor(t, func() bool { return r.a.Health() == HealthRetrying })
	r.c.setErr(&apiclient.APIError{Status: 401, Code: "unauthorized"})
	waitFor(t, func() bool { return r.a.Health() == HealthRejected })

	bad := newModApp(t, cfgWithKey())
	bad.a.d.NewClient = func(apiclient.Options) (Client, error) { return nil, errors.New("bad url") }
	_, _ = bad.a.Connect()
	if h := bad.a.Health(); h != HealthFailed {
		t.Fatalf("client error %q", h)
	}
}

func TestStop_WaitsForTheLoopAndIsIdempotent(t *testing.T) {
	r := newModApp(t, cfgWithKey())
	_, _ = r.a.Connect()
	waitFor(t, func() bool { return sweeps(r.c) > 0 })
	if err := r.a.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}
	n := sweeps(r.c)
	time.Sleep(20 * time.Millisecond)
	if sweeps(r.c) != n {
		t.Fatal("swept after Stop returned")
	}
	if err := r.a.Stop(context.Background()); err != nil {
		t.Fatal("second Stop:", err)
	}
}

func TestDepsSleep_IsTheSeamThePollerUses(t *testing.T) {
	r := newModApp(t, cfgWithKey())
	_, _ = r.a.Connect()
	waitFor(t, func() bool { return sweeps(r.c) >= 3 })
}

func TestCharts_NeverNull(t *testing.T) {
	r := newModApp(t, cfgWithKey())
	_, _ = r.a.Connect()
	if res, _ := r.a.Charts(); !res.OK || res.Charts == nil {
		t.Fatalf("%+v", res)
	}
}
