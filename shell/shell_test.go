package shell_test

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"crimsonledger/internal/config"
	"crimsonledger/internal/ui/window"
	"crimsonledger/shell"
	"crimsonledger/shell/shelltest"
)

// Shell behaviour, validated on paper before the code:
//
//	New(w, opts, mods...):  validate ids (shape, unique, not "shell") and meta; selected = resolve(store.Load().last_app)
//	                        bind shell.state, shell.select; for each module: Register(prefixed registrar)
//	                        a returned error (e.g. a binding collision) fails New; a panic only marks that module Error
//	resolve(last):          last if registered, else "scout" if registered, else the first module
//	every module call:      guard(entry, fn): recover -> entry.failed = true (status "error" from then on), log, go on
//	shell.select(id):       unknown -> error; else selected = id, Hide(old), Show(new) (cosmetic), debounced save
//	save:                   load-modify-save of shell.json (a load error starts from defaults)
//	flush (every 100 ms):   nothing until the page asked shell.state (it is booted); then one Eval with up to
//	                        PerFlush "__shell.push(id,ch,json)" calls, taken round-robin from the coalescing queue
//	status (every 1 s):     one Eval with "__shell.setStatus(id,s)" for each module whose status changed since last sent

type memStore struct {
	mu      sync.Mutex
	cfg     config.ShellConfig
	loadErr error
	saves   []string
}

func (m *memStore) Load() (config.ShellConfig, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.cfg, m.loadErr
}

func (m *memStore) Save(c config.ShellConfig) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := c.Validate(); err != nil {
		return err
	}
	m.cfg = c
	m.saves = append(m.saves, c.LastApp)
	return nil
}

func (m *memStore) saved() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]string(nil), m.saves...)
}

func store(last string) *memStore {
	return &memStore{cfg: config.ShellConfig{Version: 1, LastApp: last}}
}

type rig struct {
	w      *window.FakeWindow
	s      *shell.Shell
	scout  *shelltest.Fake
	ledger *shelltest.Fake
	store  *memStore
	logs   *logBuf
}

type logBuf struct {
	mu sync.Mutex
	b  strings.Builder
}

func (l *logBuf) logf(f string, a ...any) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.b.WriteString(strings.TrimSpace(sprintf(f, a...)) + "\n")
}

func (l *logBuf) String() string { l.mu.Lock(); defer l.mu.Unlock(); return l.b.String() }

func opts(st shell.ConfigStore, l *logBuf) shell.Options {
	return shell.Options{Store: st, Debounce: 20 * time.Millisecond, FlushEvery: time.Hour, StatusEvery: time.Hour, PerFlush: 4, Logf: l.logf}
}

func newRig(t *testing.T, last string, tweak ...func(r *rig)) *rig {
	t.Helper()
	r := &rig{w: window.NewFake(), scout: shelltest.Scout(), ledger: shelltest.Ledger(), store: store(last), logs: &logBuf{}}
	for _, f := range tweak {
		f(r)
	}
	s, err := shell.New(r.w, opts(r.store, r.logs), r.scout, r.ledger)
	if err != nil {
		t.Fatal(err)
	}
	r.s = s
	return r
}

func state(t *testing.T, w *window.FakeWindow) shell.State {
	t.Helper()
	v, err := w.Call("shell.state")
	if err != nil {
		t.Fatal(err)
	}
	return v.(shell.State)
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(2 * time.Second); time.Now().Before(end); time.Sleep(2 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("timed out waiting for %s", what)
}

// --- registry and defaults

func TestState_AppsInRegistryOrderScoutFirst(t *testing.T) {
	r := newRig(t, "")
	st := state(t, r.w)
	if len(st.Apps) != 2 || st.Apps[0].ID != "scout" || st.Apps[1].ID != "ledger" {
		t.Fatalf("apps = %+v", st.Apps)
	}
	a := st.Apps[0]
	if a.Order != 0 || st.Apps[1].Order != 1 || a.Title != "Crimson Scout" || a.Accent != shelltest.ScoutAccent || a.Icon == "" || a.Status != shell.StatusOK {
		t.Fatalf("scout tile = %+v", a)
	}
}

func TestState_ShipsTileArtwork(t *testing.T) {
	art := shell.PNGDataURI([]byte("PNG fake"))
	r := newRig(t, "", func(r *rig) { r.scout.MetaValue.Image = art })
	st := state(t, r.w)
	if st.Apps[0].Image != art || st.Apps[1].Image != "" {
		t.Fatalf("images = %q, %q", st.Apps[0].Image, st.Apps[1].Image)
	}
}

func TestDefault_IsScout(t *testing.T) {
	for name, last := range map[string]string{"empty": "", "unknown": "radar", "scout": "scout"} {
		if got := state(t, newRig(t, last).w).Selected; got != "scout" {
			t.Errorf("%s: selected %q", name, got)
		}
	}
}

func TestDefault_EvenWhenScoutIsRegisteredSecond(t *testing.T) {
	w := window.NewFake()
	s, err := shell.New(w, opts(store(""), &logBuf{}), shelltest.Ledger(), shelltest.Scout())
	if err != nil || s == nil {
		t.Fatal(err)
	}
	if got := state(t, w).Selected; got != "scout" {
		t.Fatalf("selected %q", got)
	}
}

func TestDefault_FirstModuleWithoutScout(t *testing.T) {
	w := window.NewFake()
	if _, err := shell.New(w, opts(store("gone"), &logBuf{}), shelltest.Ledger()); err != nil {
		t.Fatal(err)
	}
	if got := state(t, w).Selected; got != "ledger" {
		t.Fatalf("selected %q", got)
	}
}

func TestDefault_RestoresLastApp(t *testing.T) {
	if got := state(t, newRig(t, "ledger").w).Selected; got != "ledger" {
		t.Fatalf("selected %q", got)
	}
}

func TestDefault_UnreadableConfigFallsBackToScout(t *testing.T) {
	r := newRig(t, "ledger", func(r *rig) { r.store.loadErr = errors.New("parse shell.json: unknown field") })
	if got := state(t, r.w).Selected; got != "scout" {
		t.Fatalf("selected %q", got)
	}
	if !strings.Contains(r.logs.String(), "shell.json") {
		t.Fatalf("load error not logged: %s", r.logs)
	}
}

func TestNew_RejectsBadRegistries(t *testing.T) {
	cases := map[string][]shell.Module{
		"duplicate id":   {shelltest.Scout(), shelltest.Scout()},
		"reserved shell": {shelltest.New("shell", "Shell", "#000000")},
		"bad id":         {shelltest.New("Scout!", "x", "#000000")},
		"empty title":    {shelltest.New("scout", "", "#000000")},
		"bad accent":     {shelltest.New("scout", "Scout", "red")},
		"no modules":     {},
	}
	bad := shelltest.Scout()
	bad.MetaValue.Icon = `M0 0"/><script>`
	cases["bad icon"] = []shell.Module{bad}
	for name, img := range map[string]string{
		"image not png":  "data:image/svg+xml;base64,PHN2Zz4=",
		"image markup":   `data:image/png;base64,AAAA"><script>`,
		"image too big":  "data:image/png;base64," + strings.Repeat("A", 200<<10),
		"image not data": "https://example.com/a.png",
	} {
		m := shelltest.Scout()
		m.MetaValue.Image = img
		cases[name] = []shell.Module{m}
	}
	for name, mods := range cases {
		if _, err := shell.New(window.NewFake(), opts(store(""), &logBuf{}), mods...); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

// --- bindings

func TestBindings_ArePrefixedWithTheModuleID(t *testing.T) {
	r := newRig(t, "")
	for _, n := range []string{"scout.ping", "scout.slow", "scout.boom", "ledger.ping", "ledger.slow", "shell.state", "shell.select"} {
		if !r.w.Has(n) {
			t.Errorf("%s not bound", n)
		}
	}
	for _, n := range []string{"ping", "slow", "state"} {
		if r.w.Has(n) {
			t.Errorf("unprefixed %s bound", n)
		}
	}
	v, err := r.w.Call("ledger.ping", "hi")
	if err != nil || v != "pong:ledger:hi" {
		t.Fatalf("ledger.ping = %v, %v", v, err)
	}
	if v, err := r.w.Call("scout.slow", 4); err != nil || v != 8 {
		t.Fatalf("scout.slow = %v, %v", v, err)
	}
	if got := strings.Join(r.s.Bindings("scout"), ","); got != "boom,ping,slow" {
		t.Fatalf("Bindings(scout) = %s", got)
	}
}

type twiceModule struct{ *shelltest.Fake }

func (m twiceModule) Register(r shell.Registrar) error {
	if err := r.Bind("ping", func() (int, error) { return 1, nil }); err != nil {
		return err
	}
	return r.BindAsync("ping", func() (int, error) { return 2, nil })
}

func TestBindings_CollisionIsAnError(t *testing.T) {
	_, err := shell.New(window.NewFake(), opts(store(""), &logBuf{}), twiceModule{shelltest.Scout()}, shelltest.Ledger())
	if err == nil || !strings.Contains(err.Error(), "scout.ping") {
		t.Fatalf("err = %v", err)
	}
}

type nameModule struct {
	*shelltest.Fake
	name string
	fn   any
}

func (m nameModule) Register(r shell.Registrar) error { return r.Bind(m.name, m.fn) }

func TestBindings_RejectBadNamesAndNonFuncs(t *testing.T) {
	ok := func() (int, error) { return 1, nil }
	for name, m := range map[string]nameModule{
		"dot":      {shelltest.Scout(), "a.b", ok},
		"empty":    {shelltest.Scout(), "", ok},
		"space":    {shelltest.Scout(), "a b", ok},
		"not func": {shelltest.Scout(), "x", 42},
	} {
		if _, err := shell.New(window.NewFake(), opts(store(""), &logBuf{}), m); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

// --- select and persistence

func TestSelect_SwitchesAndCallsShowHideOnly(t *testing.T) {
	r := newRig(t, "")
	if _, err := r.w.Call("shell.select", "ledger"); err != nil {
		t.Fatal(err)
	}
	if got := state(t, r.w).Selected; got != "ledger" {
		t.Fatalf("selected %q", got)
	}
	if r.scout.Count("Hide") != 1 || r.ledger.Count("Show") != 1 {
		t.Fatalf("scout %v ledger %v", r.scout.Calls(), r.ledger.Calls())
	}
	for _, f := range []*shelltest.Fake{r.scout, r.ledger} {
		if f.Count("Stop") != 0 || f.Count("Start") != 0 {
			t.Fatalf("switching started or stopped a module: %v", f.Calls())
		}
	}
	// selecting the shown app again is a no-op
	if _, err := r.w.Call("shell.select", "ledger"); err != nil || r.ledger.Count("Show") != 1 {
		t.Fatalf("reselect: %v %v", err, r.ledger.Calls())
	}
}

func TestSelect_UnknownIsAnError(t *testing.T) {
	r := newRig(t, "")
	for _, id := range []string{"", "radar", "shell"} {
		if _, err := r.w.Call("shell.select", id); err == nil {
			t.Errorf("selected %q", id)
		}
	}
	if got := state(t, r.w).Selected; got != "scout" {
		t.Fatalf("selected %q", got)
	}
}

func TestSelect_IsPersistedDebounced(t *testing.T) {
	r := newRig(t, "")
	for _, id := range []string{"ledger", "scout", "ledger"} {
		if _, err := r.w.Call("shell.select", id); err != nil {
			t.Fatal(err)
		}
	}
	eventually(t, "save", func() bool { return len(r.store.saved()) > 0 })
	time.Sleep(60 * time.Millisecond)
	if got := r.store.saved(); len(got) != 1 || got[0] != "ledger" {
		t.Fatalf("saves = %v", got)
	}
}

func TestStop_FlushesAPendingSave(t *testing.T) {
	r := newRig(t, "")
	o := opts(r.store, r.logs)
	o.Debounce = time.Hour
	s, err := shell.New(window.NewFake(), o, shelltest.Scout(), shelltest.Ledger())
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Select("ledger"); err != nil {
		t.Fatal(err)
	}
	if err := s.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := r.store.saved(); len(got) != 1 || got[0] != "ledger" {
		t.Fatalf("saves = %v", got)
	}
}

func TestSave_KeepsVersionAndStartsFromDefaultsOnLoadError(t *testing.T) {
	r := newRig(t, "")
	r.store.mu.Lock()
	r.store.loadErr = errors.New("broken")
	r.store.mu.Unlock()
	if err := r.s.Select("ledger"); err != nil {
		t.Fatal(err)
	}
	eventually(t, "save", func() bool { return len(r.store.saved()) == 1 })
	if r.store.cfg.Version != 1 || r.store.cfg.LastApp != "ledger" {
		t.Fatalf("saved %+v", r.store.cfg)
	}
}

func TestFileStore_RoundTripThroughConfig(t *testing.T) {
	t.Setenv(config.HomeEnv, t.TempDir())
	st := shell.FileStore()
	c, err := st.Load()
	if err != nil || c.LastApp != "scout" {
		t.Fatalf("first load %+v %v", c, err)
	}
	c.LastApp = "ledger"
	if err := st.Save(c); err != nil {
		t.Fatal(err)
	}
	if c, err := st.Load(); err != nil || c.LastApp != "ledger" {
		t.Fatalf("reload %+v %v", c, err)
	}
	w := window.NewFake()
	if _, err := shell.New(w, shell.Options{Store: st, Logf: (&logBuf{}).logf}, shelltest.Scout(), shelltest.Ledger()); err != nil {
		t.Fatal(err)
	}
	if got := state(t, w).Selected; got != "ledger" {
		t.Fatalf("selected %q", got)
	}
}

// --- lifecycle and panic isolation

func TestStart_StartsEveryModuleAndShowsOnlyTheSelected(t *testing.T) {
	r := newRig(t, "ledger")
	if err := r.s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = r.s.Stop(context.Background()) }()
	if r.scout.Count("Start") != 1 || r.ledger.Count("Start") != 1 {
		t.Fatal("not every module started")
	}
	if r.ledger.Count("Show") != 1 || r.scout.Count("Hide") != 1 || r.scout.Count("Show") != 0 {
		t.Fatalf("scout %v ledger %v", r.scout.Calls(), r.ledger.Calls())
	}
}

func TestStop_StopsEveryModule(t *testing.T) {
	r := newRig(t, "")
	_ = r.s.Start(context.Background())
	if err := r.s.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}
	if r.scout.Count("Stop") != 1 || r.ledger.Count("Stop") != 1 {
		t.Fatal("not every module stopped")
	}
}

func statusOf(st shell.State, id string) shell.Status {
	for _, a := range st.Apps {
		if a.ID == id {
			return a.Status
		}
	}
	return ""
}

func TestPanic_InABindingIsolatesTheModule(t *testing.T) {
	r := newRig(t, "")
	_, err := r.w.Call("scout.boom")
	if err == nil || strings.Contains(err.Error(), "boom in") {
		t.Fatalf("err = %v (must be an error, without the panic text)", err)
	}
	st := state(t, r.w)
	if statusOf(st, "scout") != shell.StatusError || statusOf(st, "ledger") != shell.StatusOK {
		t.Fatalf("statuses %+v", st.Apps)
	}
	if v, err := r.w.Call("ledger.ping", "x"); err != nil || v != "pong:ledger:x" {
		t.Fatalf("ledger broken by scout's panic: %v %v", v, err)
	}
	if !strings.Contains(r.logs.String(), "scout") {
		t.Fatalf("panic not logged: %s", r.logs)
	}
}

func TestPanic_InLifecycleCallsIsolatesTheModule(t *testing.T) {
	for _, where := range []string{"Start", "Show", "Hide", "Status", "Stop", "Register"} {
		t.Run(where, func(t *testing.T) {
			r := newRig(t, "", func(r *rig) { r.scout.Panic[where] = true })
			_ = r.s.Start(context.Background())
			_ = r.s.Select("ledger")
			_ = r.s.Select("scout")
			if err := r.s.Stop(context.Background()); err != nil && where != "Stop" {
				t.Fatal(err)
			}
			st := state(t, r.w)
			if statusOf(st, "scout") != shell.StatusError {
				t.Fatalf("scout status %q", statusOf(st, "scout"))
			}
			if statusOf(st, "ledger") != shell.StatusOK || r.ledger.Count("Start") != 1 || r.ledger.Count("Stop") != 1 {
				t.Fatalf("ledger affected: %q %v", statusOf(st, "ledger"), r.ledger.Calls())
			}
		})
	}
}

func TestPanic_InAModuleGoroutineIsRecovered(t *testing.T) {
	r := newRig(t, "")
	done := make(chan struct{})
	r.ledger.Registrar().Go(func() { defer close(done); panic("worker died") })
	<-done
	eventually(t, "ledger error", func() bool { return statusOf(state(t, r.w), "ledger") == shell.StatusError })
	if statusOf(state(t, r.w), "scout") != shell.StatusOK {
		t.Fatal("scout affected")
	}
}

func TestStart_ErrorMarksOnlyThatModule(t *testing.T) {
	r := newRig(t, "", func(r *rig) { r.ledger.StartErr = shelltest.ErrFake })
	err := r.s.Start(context.Background())
	defer func() { _ = r.s.Stop(context.Background()) }()
	if !errors.Is(err, shelltest.ErrFake) {
		t.Fatalf("err = %v", err)
	}
	st := state(t, r.w)
	if statusOf(st, "ledger") != shell.StatusError || statusOf(st, "scout") != shell.StatusOK {
		t.Fatalf("statuses %+v", st.Apps)
	}
}

// --- pushes

func TestPush_NothingIsSentBeforeThePageBooted(t *testing.T) {
	r := newRig(t, "")
	if err := r.scout.Registrar().Push("tick", []byte(`{"n":1}`)); err != nil {
		t.Fatal(err)
	}
	r.s.Flush()
	r.s.SyncStatus()
	if n := len(r.w.EvalCalls()); n != 0 {
		t.Fatalf("%d evals before boot", n)
	}
	state(t, r.w) // the page boots
	r.s.Flush()
	if got := r.w.EvalCalls(); len(got) != 1 || got[0] != `window.__shell.push("scout","tick",{"n":1});` {
		t.Fatalf("evals %q", got)
	}
}

func TestPush_CoalescesAndFlushesRoundRobinInOneEval(t *testing.T) {
	r := newRig(t, "")
	state(t, r.w)
	sr, lr := r.scout.Registrar(), r.ledger.Registrar()
	for i := 0; i < 50; i++ {
		_ = sr.Push("tick", []byte(`{"n":`+itoa(i)+`}`))
	}
	_ = sr.Push("log", []byte(`"a"`))
	_ = sr.Push("extra", []byte(`1`))
	_ = sr.Push("more", []byte(`2`))
	_ = lr.Push("tick", []byte(`{"n":7}`))
	r.s.Flush() // PerFlush is 4
	got := r.w.EvalCalls()
	want := `window.__shell.push("scout","tick",{"n":49});window.__shell.push("ledger","tick",{"n":7});` +
		`window.__shell.push("scout","log","a");window.__shell.push("scout","extra",1);`
	if len(got) != 1 || got[0] != want {
		t.Fatalf("evals\n%q\nwant\n%q", got, want)
	}
	r.s.Flush()
	if got := r.w.EvalCalls(); len(got) != 2 || got[1] != `window.__shell.push("scout","more",2);` {
		t.Fatalf("second flush %q", got)
	}
	r.s.Flush()
	if n := len(r.w.EvalCalls()); n != 2 {
		t.Fatal("an empty flush evaluated something")
	}
}

func TestPush_RejectsInvalidJSONAndChannels(t *testing.T) {
	r := newRig(t, "")
	reg := r.scout.Registrar()
	for name, c := range map[string][2]string{
		"bad json":     {"tick", `{"n":`},
		"js not json":  {"tick", `alert(1)`},
		"empty":        {"tick", ``},
		"bad channel":  {"a.b", `1`},
		"quote chan":   {`a"b`, `1`},
		"empty chan":   {"", `1`},
		"trailing ops": {"tick", `1);alert(1`},
	} {
		if err := reg.Push(c[0], []byte(c[1])); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestPush_KeepsAPIStringsInsideTheJSONValue(t *testing.T) {
	r := newRig(t, "")
	state(t, r.w)
	_ = r.scout.Registrar().Push("tick", []byte(`"</script><b> "`))
	r.s.Flush()
	got := r.w.EvalCalls()[0]
	if !strings.HasPrefix(got, `window.__shell.push("scout","tick","`) || strings.Count(got, `window.__shell.push(`) != 1 {
		t.Fatalf("eval %q", got)
	}
}

func TestStatus_PushedOnlyOnChange(t *testing.T) {
	r := newRig(t, "")
	state(t, r.w) // boot: the page now knows both are ok
	r.s.SyncStatus()
	if n := len(r.w.EvalCalls()); n != 0 {
		t.Fatalf("%d evals without a change", n)
	}
	r.scout.SetStatus(shell.StatusBusy)
	r.s.SyncStatus()
	r.s.SyncStatus()
	got := r.w.EvalCalls()
	if len(got) != 1 || got[0] != `window.__shell.setStatus("scout","busy");` {
		t.Fatalf("evals %q", got)
	}
	r.scout.SetStatus(shell.StatusWarn)
	r.ledger.SetStatus(shell.Status("weird")) // unknown values are shown as idle
	r.s.SyncStatus()
	if got := r.w.EvalCalls(); len(got) != 2 || got[1] != `window.__shell.setStatus("scout","warn");window.__shell.setStatus("ledger","idle");` {
		t.Fatalf("evals %q", got)
	}
}

func TestLoops_FlushAndStatusRunOnTheirOwn(t *testing.T) {
	r := newRig(t, "")
	o := opts(r.store, r.logs)
	o.FlushEvery, o.StatusEvery = 5*time.Millisecond, 5*time.Millisecond
	w := window.NewFake()
	sc := shelltest.Scout()
	s, err := shell.New(w, o, sc, shelltest.Ledger())
	if err != nil {
		t.Fatal(err)
	}
	_ = s.Start(context.Background())
	state(t, w)
	_ = sc.Registrar().Push("tick", []byte(`1`))
	sc.SetStatus(shell.StatusError)
	eventually(t, "push and status evals", func() bool {
		all := strings.Join(w.EvalCalls(), "")
		return strings.Contains(all, `push("scout","tick",1)`) && strings.Contains(all, `setStatus("scout","error")`)
	})
	if err := s.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestDefaults_Rates(t *testing.T) {
	o := shell.Options{}.WithDefaults()
	if o.FlushEvery != 100*time.Millisecond || o.StatusEvery != time.Second || o.PerFlush < 8 || o.Debounce <= 0 || o.Store == nil || o.Logf == nil {
		t.Fatalf("defaults %+v", o)
	}
}
