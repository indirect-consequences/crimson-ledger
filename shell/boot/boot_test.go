package boot

import (
	"bytes"
	"context"
	"errors"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"crimsonledger/internal/config"
	"crimsonledger/internal/ui/preflight"
	"crimsonledger/internal/ui/selftest"
	"crimsonledger/internal/ui/window"
	"crimsonledger/shell"
	"crimsonledger/shell/shelltest"
)

// The crimson executable (docs/plans/merge-apps.md D6, M5), validated on paper before the code.
//
// Flags (ParseFlags; Go flag syntax, so -x and --x, "--app=id" and "--app id" are the same):
//
//	--selftest        load the page in the real window, check the shell and every app, print SELFTEST OK, exit 0
//	--version         print "crimson <version>" and exit 0 (no preflight, no window)
//	--app=<id>        app selected at launch for this run only (overrides shell.json last_app; not saved unless
//	                  the user switches); must be a registered module id
//	-h, --help        usage on stdout, exit 0
//	-psn_*            ignored (macOS Finder process serial number)
//	anything else (unknown flag, positional arg, empty --app) -> usage on stderr, exit 2
//
// Exit codes (the old launcher's, plus usage):
//
//	0  ok (window closed; or --version/--help; or SELFTEST OK)
//	1  start failed (modules, shell, page or window error; SELFTEST FAILED)
//	2  bad command line
//	70 built without -tags webview (window.ErrBuiltWithoutWebview)
//	78 missing system libraries (preflight.Report on stderr + preflight.Dialog, as the launcher did)
//
// Startup order (Run):
//
//	flags -> (version/help) -> preflight.Check("Crimson") in-process -> Modules() (Scout, Ledger)
//	-> --app validated against the module ids -> NewWindow{Title "Crimson", 1100x860, Debug false}
//	-> shell.New(w, opts, mods...) (Register in order) -> s.Page()
//	-> selftest only: selftest.Inject(html, nonce, ids), selftest.Bind, Watchdog
//	-> w.SetHTML -> s.Start (not in a self-test: no uploads from a check run; a Start error is logged, never
//	   fatal: the shell marks that app Error and the other keeps running) -> w.Run
//	-> s.Stop (reverse order, bounded by StopTimeout) -> w.Destroy -> exit code
//
// Self-test: the page reports selftestDone(mounted, problem); the binding prints the verdict and terminates the
// window, Run then stops the shell and returns 0 or 1. The watchdog (no report in time) exits 1 directly.

type timeline struct {
	mu sync.Mutex
	ev []string
}

func (l *timeline) add(e string) { l.mu.Lock(); l.ev = append(l.ev, e); l.mu.Unlock() }
func (l *timeline) all() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.ev...)
}

// recWindow is a FakeWindow that logs its lifecycle and runs onRun as the "event loop".
type recWindow struct {
	*window.FakeWindow
	log   *timeline
	onRun func(w *recWindow)
}

func (w *recWindow) SetHTML(h string) error { w.log.add("SetHTML"); return w.FakeWindow.SetHTML(h) }
func (w *recWindow) Run() {
	w.log.add("Run")
	if w.onRun != nil {
		w.onRun(w)
	}
}
func (w *recWindow) Destroy() { w.log.add("Destroy"); w.FakeWindow.Destroy() }

// recModule logs Register/Start/Stop around a shelltest fake.
type recModule struct {
	*shelltest.Fake
	log      *timeline
	stopWait time.Duration
}

func (m *recModule) Register(r shell.Registrar) error {
	m.log.add(m.ID() + ".Register")
	return m.Fake.Register(r)
}
func (m *recModule) Start(ctx context.Context) error {
	m.log.add(m.ID() + ".Start")
	return m.Fake.Start(ctx)
}
func (m *recModule) Stop(ctx context.Context) error {
	m.log.add(m.ID() + ".Stop")
	if m.stopWait > 0 {
		select {
		case <-time.After(m.stopWait):
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return m.Fake.Stop(ctx)
}

type memStore struct {
	mu    sync.Mutex
	c     config.ShellConfig
	saves int
}

func (s *memStore) Load() (config.ShellConfig, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.c, nil
}
func (s *memStore) Save(c config.ShellConfig) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.c, s.saves = c, s.saves+1
	return nil
}

type rig struct {
	log            *timeline
	d              Deps
	out, errOut    *bytes.Buffer
	win            *recWindow
	winOpts        window.Options
	scout, ledger  *recModule
	store          *memStore
	missing        []preflight.Missing
	dialogs        int
	exits          []int
	watchdogs      int
	logged         *bytes.Buffer
	newWindowErr   error
	modulesErr     error
	modulesCalled  bool
	preflightCalls int
}

func newRig(t *testing.T) *rig {
	t.Helper()
	r := &rig{log: &timeline{}, out: &bytes.Buffer{}, errOut: &bytes.Buffer{}, logged: &bytes.Buffer{}}
	r.store = &memStore{c: config.ShellDefaults()}
	r.scout = &recModule{Fake: shelltest.Scout(), log: r.log}
	r.ledger = &recModule{Fake: shelltest.Ledger(), log: r.log}
	r.win = &recWindow{FakeWindow: window.NewFake(), log: r.log}
	var logMu sync.Mutex
	r.d = Deps{
		Version: "1.2.3-test",
		Stdout:  r.out,
		Stderr:  r.errOut,
		Check: func(app string) []preflight.Missing {
			r.preflightCalls++
			r.log.add("preflight:" + app)
			return r.missing
		},
		Family: func() string { return "debian" },
		Dialog: func(string, []preflight.Missing) { r.dialogs++ },
		Modules: func() ([]shell.Module, error) {
			r.modulesCalled = true
			r.log.add("modules")
			if r.modulesErr != nil {
				return nil, r.modulesErr
			}
			return []shell.Module{r.scout, r.ledger}, nil
		},
		NewWindow: func(o window.Options) (window.Window, error) {
			r.winOpts = o
			r.log.add("window")
			if r.newWindowErr != nil {
				return nil, r.newWindowErr
			}
			return r.win, nil
		},
		Store:       r.store,
		Exit:        func(c int) { r.exits = append(r.exits, c) },
		Watchdog:    func(io.Writer, func(int)) { r.watchdogs++ },
		Logf:        func(f string, a ...any) { logMu.Lock(); defer logMu.Unlock(); r.logged.WriteString(f + "\n") },
		StopTimeout: 2 * time.Second,
		Shell:       shell.Options{FlushEvery: 5 * time.Millisecond, StatusEvery: 5 * time.Millisecond},
	}
	return r
}

func (r *rig) run(args ...string) int { return Run(args, r.d) }

// --- flags

func TestParseFlags(t *testing.T) {
	cases := []struct {
		args []string
		want Flags
		err  bool
	}{
		{nil, Flags{}, false},
		{[]string{"--selftest"}, Flags{SelfTest: true}, false},
		{[]string{"-selftest"}, Flags{SelfTest: true}, false},
		{[]string{"--version"}, Flags{Version: true}, false},
		{[]string{"--app=ledger"}, Flags{App: "ledger"}, false},
		{[]string{"--app", "scout", "--selftest"}, Flags{App: "scout", SelfTest: true}, false},
		{[]string{"-psn_0_12345"}, Flags{}, false},
		{[]string{"--help"}, Flags{Help: true}, false},
		{[]string{"-h"}, Flags{Help: true}, false},
		{[]string{"--app="}, Flags{}, true},
		{[]string{"--app=Ledger!"}, Flags{}, true},
		{[]string{"--nope"}, Flags{}, true},
		{[]string{"stray"}, Flags{}, true},
		{[]string{"--app"}, Flags{}, true},
	}
	for _, c := range cases {
		got, err := ParseFlags(c.args)
		if (err != nil) != c.err {
			t.Errorf("%q: err %v, want error %v", c.args, err, c.err)
			continue
		}
		if err == nil && got != c.want {
			t.Errorf("%q: %+v, want %+v", c.args, got, c.want)
		}
	}
}

func TestRun_Version(t *testing.T) {
	r := newRig(t)
	if code := r.run("--version"); code != ExitOK {
		t.Fatalf("code %d", code)
	}
	if r.out.String() != "crimson 1.2.3-test\n" || r.preflightCalls != 0 || r.modulesCalled {
		t.Fatalf("out=%q preflight=%d modules=%v", r.out.String(), r.preflightCalls, r.modulesCalled)
	}
}

func TestRun_Help(t *testing.T) {
	r := newRig(t)
	if code := r.run("--help"); code != ExitOK || !strings.Contains(r.out.String(), "--selftest") || r.preflightCalls != 0 {
		t.Fatalf("code %d out=%q", code, r.out.String())
	}
}

func TestRun_BadCommandLine(t *testing.T) {
	r := newRig(t)
	if code := r.run("--bogus"); code != ExitUsage {
		t.Fatalf("code %d", code)
	}
	if !strings.Contains(r.errOut.String(), "usage: crimson") || r.preflightCalls != 0 || r.out.Len() != 0 {
		t.Fatalf("stderr=%q", r.errOut.String())
	}
}

// --- exit codes

func TestRun_MissingLibraries_Exit78WithTheLaunchersMessage(t *testing.T) {
	r := newRig(t)
	r.missing = []preflight.Missing{{Name: "libgtk-3.so.0", Why: "window toolkit", Install: map[string]string{"debian": "sudo apt install libgtk-3-0"}}}
	if code := r.run(); code != ExitMissingLibs || ExitMissingLibs != 78 {
		t.Fatalf("code %d", code)
	}
	want := &bytes.Buffer{}
	preflight.Report(want, "Crimson", r.missing, "debian")
	if r.errOut.String() != want.String() || r.dialogs != 1 {
		t.Fatalf("stderr=%q dialogs=%d", r.errOut.String(), r.dialogs)
	}
	if r.modulesCalled || r.winOpts.Title != "" {
		t.Fatal("nothing may start after a failed preflight")
	}
}

func TestRun_BuiltWithoutWebview_Exit70(t *testing.T) {
	r := newRig(t)
	r.newWindowErr = window.ErrBuiltWithoutWebview
	if code := r.run(); code != ExitBuiltWithoutWebview || ExitBuiltWithoutWebview != 70 {
		t.Fatalf("code %d", code)
	}
	if !strings.Contains(r.errOut.String(), "crimson: "+window.ErrBuiltWithoutWebview.Error()) {
		t.Fatalf("stderr=%q", r.errOut.String())
	}
}

func TestRun_SelfTestWithoutWebview_Exit70(t *testing.T) {
	r := newRig(t)
	r.newWindowErr = window.ErrBuiltWithoutWebview
	if code := r.run("--selftest"); code != ExitBuiltWithoutWebview || strings.Contains(r.out.String(), "SELFTEST OK") {
		t.Fatalf("code %d out=%q", code, r.out.String())
	}
}

func TestRun_StartFailures_Exit1(t *testing.T) {
	r := newRig(t)
	r.newWindowErr = window.ErrNoWebView
	if code := r.run(); code != ExitStartFailed {
		t.Fatalf("window error: code %d", code)
	}
	r = newRig(t)
	r.modulesErr = errors.New("maps: bad bundle")
	if code := r.run(); code != ExitStartFailed || !strings.Contains(r.errOut.String(), "maps: bad bundle") || r.winOpts.Title != "" {
		t.Fatalf("modules error: code %d stderr=%q", code, r.errOut.String())
	}
	r = newRig(t)
	r.ledger.Fake = shelltest.New("scout", "Twin", "#123456") // duplicate id: shell.New refuses
	if code := r.run(); code != ExitStartFailed || !r.win.Gone {
		t.Fatalf("shell error: code %d gone=%v", code, r.win.Gone)
	}
}

// --- startup order and window

func TestRun_StartupOrder(t *testing.T) {
	r := newRig(t)
	if code := r.run(); code != ExitOK {
		t.Fatalf("code %d stderr=%q", code, r.errOut.String())
	}
	want := []string{"preflight:Crimson", "modules", "window", "scout.Register", "ledger.Register", "SetHTML",
		"scout.Start", "ledger.Start", "Run", "ledger.Stop", "scout.Stop", "Destroy"}
	if got := r.log.all(); strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("order\n got %v\nwant %v", got, want)
	}
}

func TestRun_WindowIsCrimson1100x860WithoutDevtools(t *testing.T) {
	r := newRig(t)
	_ = r.run()
	if r.winOpts != (window.Options{Title: "Crimson", Width: 1100, Height: 860}) {
		t.Fatalf("%+v", r.winOpts)
	}
}

func TestRun_PageHoldsTheShellAndBothApps(t *testing.T) {
	r := newRig(t)
	r.win.onRun = func(w *recWindow) {
		v, err := w.Call("shell.state")
		if err != nil {
			t.Error(err)
			return
		}
		st := v.(shell.State)
		if len(st.Apps) != 2 || st.Apps[0].ID != "scout" || st.Apps[1].ID != "ledger" || st.Selected != "scout" {
			t.Errorf("state %+v", st)
		}
	}
	_ = r.run()
	h := r.win.HTML
	for _, want := range []string{"Content-Security-Policy", `id="bar"`, `<template id="tpl-scout">`, `<template id="tpl-ledger">`, "window.__shell.boot()"} {
		if !strings.Contains(h, want) {
			t.Errorf("page lacks %q", want)
		}
	}
	if strings.Contains(h, selftest.DoneBinding) || r.win.Has(selftest.DoneBinding) {
		t.Error("self-test hook outside a self-test")
	}
}

func TestRun_StartErrorIsLoggedNotFatal(t *testing.T) {
	r := newRig(t)
	r.scout.StartErr = errors.New("no server")
	if code := r.run(); code != ExitOK {
		t.Fatalf("code %d", code)
	}
	if !strings.Contains(r.logged.String(), "start") {
		t.Fatalf("not logged: %q", r.logged.String())
	}
}

func TestRun_StopIsBounded(t *testing.T) {
	r := newRig(t)
	r.d.StopTimeout = 50 * time.Millisecond
	r.ledger.stopWait = time.Minute
	t0 := time.Now()
	if code := r.run(); code != ExitOK {
		t.Fatalf("code %d", code)
	}
	if time.Since(t0) > 5*time.Second {
		t.Fatal("Stop was not bounded")
	}
	if !r.win.Gone {
		t.Fatal("window not destroyed after a slow stop")
	}
}

// --- --app

func selectedAtBoot(t *testing.T, r *rig, args ...string) string {
	t.Helper()
	var sel string
	r.win.onRun = func(w *recWindow) {
		v, err := w.Call("shell.state")
		if err != nil {
			t.Fatal(err)
		}
		sel = v.(shell.State).Selected
	}
	if code := r.run(args...); code != ExitOK {
		t.Fatalf("code %d stderr=%q", code, r.errOut.String())
	}
	return sel
}

func TestRun_LastAppIsRestored(t *testing.T) {
	r := newRig(t)
	r.store.c.LastApp = "ledger"
	if got := selectedAtBoot(t, r); got != "ledger" {
		t.Fatalf("selected %q", got)
	}
}

func TestRun_AppFlagOverridesLastAppForThisRunOnly(t *testing.T) {
	r := newRig(t)
	r.store.c.LastApp = "ledger"
	if got := selectedAtBoot(t, r, "--app=scout"); got != "scout" {
		t.Fatalf("selected %q", got)
	}
	if r.store.c.LastApp != "ledger" {
		t.Fatalf("the override was saved: %+v", r.store.c)
	}
}

func TestRun_AppFlagThenUserSwitchIsSaved(t *testing.T) {
	r := newRig(t)
	r.win.onRun = func(w *recWindow) {
		_, _ = w.Call("shell.state")
		if _, err := w.Call("shell.select", "ledger"); err != nil {
			t.Error(err)
		}
	}
	if code := r.run("--app", "scout"); code != ExitOK || r.store.c.LastApp != "ledger" {
		t.Fatalf("code %d saved %+v", code, r.store.c)
	}
}

func TestRun_AppFlagUnknownApp_Exit2BeforeTheWindow(t *testing.T) {
	r := newRig(t)
	if code := r.run("--app=radar"); code != ExitUsage {
		t.Fatalf("code %d", code)
	}
	if r.winOpts.Title != "" || !strings.Contains(r.errOut.String(), "scout, ledger") {
		t.Fatalf("stderr=%q", r.errOut.String())
	}
}

// --- self-test

func TestRun_SelfTest_OK(t *testing.T) {
	r := newRig(t)
	r.win.onRun = func(w *recWindow) {
		if _, err := w.Call(selftest.DoneBinding, []string{"scout", "ledger"}, ""); err != nil {
			t.Error(err)
		}
	}
	code := r.run("--selftest")
	if code != ExitOK || r.out.String() != "SELFTEST OK\n" || !r.win.Terminated {
		t.Fatalf("code %d out=%q terminated=%v", code, r.out.String(), r.win.Terminated)
	}
	if !strings.Contains(r.win.HTML, selftest.DoneBinding) || !strings.Contains(r.win.HTML, `"scout","ledger"`) || r.watchdogs != 1 {
		t.Fatalf("self-test not wired (watchdogs %d)", r.watchdogs)
	}
	if r.scout.Count("Start") != 0 || r.ledger.Count("Start") != 0 {
		t.Fatal("a self-test must not start background work (no uploads)")
	}
	if r.scout.Count("Stop") != 1 || r.ledger.Count("Stop") != 1 || !r.win.Gone {
		t.Fatal("the shell was not stopped and the window not destroyed")
	}
	if len(r.exits) != 0 {
		t.Fatalf("exit called directly: %v (Run must return the code)", r.exits)
	}
}

func TestRun_SelfTest_FailsWhenAnAppDidNotMount(t *testing.T) {
	r := newRig(t)
	r.win.onRun = func(w *recWindow) { _, _ = w.Call(selftest.DoneBinding, []string{"scout"}, "") }
	if code := r.run("--selftest"); code != ExitStartFailed || !strings.HasPrefix(r.out.String(), "SELFTEST FAILED") {
		t.Fatalf("code %d out=%q", code, r.out.String())
	}
}

func TestRun_SelfTest_WindowClosedWithoutAReportFails(t *testing.T) {
	r := newRig(t)
	if code := r.run("--selftest"); code != ExitStartFailed {
		t.Fatalf("code %d", code)
	}
}

func TestProduction_HasEveryDependency(t *testing.T) {
	d := Production("v9", func() ([]shell.Module, error) { return nil, nil })
	if d.Version != "v9" || d.Stdout == nil || d.Stderr == nil || d.Check == nil || d.Family == nil || d.Dialog == nil ||
		d.Modules == nil || d.NewWindow == nil || d.Exit == nil || d.Watchdog == nil || d.Logf == nil || d.StopTimeout <= 0 {
		t.Fatalf("%+v", d)
	}
	if d.Store != nil {
		t.Fatal("production uses shell.FileStore (nil Store)")
	}
}
