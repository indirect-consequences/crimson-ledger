package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"crimsonledger/internal/apiserver"
	"crimsonledger/internal/config"
	"crimsonledger/internal/store/sqlitestore"
	"crimsonledger/internal/testkit"
	"crimsonledger/internal/ui/preflight"
	"crimsonledger/internal/ui/window"
	"crimsonledger/shell"
	"crimsonledger/shell/boot"
	ledger "crimsonledger/viewer/module"
)

// M5 integration (docs/plans/merge-apps.md section 12), written before the wiring existed:
//
//	API:    the real apiserver handler over a real SQLite store in a temp dir, behind httptest (loopback only), one
//	        ingest key (Scout) and one view key (Ledger); every request is counted per path.
//	Config: a temp CRIMSON_LEDGER_HOME with logger.json (server, ingest key, logs dir, tail from start, auto start,
//	        ruleset normal) and viewer.json (server, view key, ruleset normal). shell.json starts empty (-> Scout).
//	App:    boot.Run with the production deps except the window (a FakeWindow whose Run is the script below), the
//	        preflight (passes) and Ledger's poll wait (a few ms instead of >= 5 s, through ledger.NewWithSleep).
//	        The modules are wired exactly like main: wire(newLedger) -> [Scout, Ledger].
//	Script (inside Run, i.e. while the window is open):
//	  1. shell.state (the page's boot) -> Scout selected; then shell.select("ledger")      [Scout hidden]
//	  2. write a combat log with player A -> Scout tails, parses and POSTs /v1/pings;
//	     Ledger's next sweep returns A and Ledger pushes an "update" that names A
//	  3. two more lines for A at new positions -> /v1/pings count keeps rising while Scout is hidden
//	  4. shell.select("scout")                                                               [Ledger hidden]
//	     /v1/sweep count keeps rising; a line for player B is uploaded and a later Ledger push names B
//	  5. scout.getStatus answers while hidden with pingsSent > 0; terminate -> Run returns 0; Stop ends both apps.
func TestIntegration_BothAppsLiveAgainstALocalAPI(t *testing.T) {
	if testing.Short() {
		t.Skip("integration: a few seconds of real tailing and uploading")
	}
	home := testkit.TempHome(t)
	api := startAPI(t)
	logs := filepath.Join(home, "logs")
	if err := os.MkdirAll(logs, 0o700); err != nil {
		t.Fatal(err)
	}
	lc := config.LoggerDefaults()
	lc.ServerURL, lc.APIKey, lc.LogsDir, lc.SourceName = api.url, api.ingest, logs, "it-scout"
	lc.Ruleset, lc.TailFromStart, lc.AutoStartUpload, lc.UploadIntervalMS = "normal", true, true, 500
	if err := config.Save("logger.json", lc); err != nil {
		t.Fatal(err)
	}
	vc := config.ViewerDefaults()
	vc.ServerURL, vc.APIKey, vc.Ruleset = api.url, api.view, "normal"
	if err := config.Save("viewer.json", vc); err != nil {
		t.Fatal(err)
	}

	fast := func(ctx context.Context, _ time.Duration) error {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(20 * time.Millisecond):
			return nil
		}
	}
	w := &scriptWindow{FakeWindow: window.NewFake()}
	out, errOut := &bytes.Buffer{}, &bytes.Buffer{}
	d := boot.Production("it", func() ([]shell.Module, error) {
		return wire(func() (*ledger.Ledger, error) { return ledger.NewWithSleep(fast) })
	})
	d.Stdout, d.Stderr = out, errOut
	d.Check = func(string) []preflight.Missing { return nil }
	d.NewWindow = func(window.Options) (window.Window, error) { return w, nil }
	d.Logf = t.Logf
	d.Shell = shell.Options{FlushEvery: 10 * time.Millisecond, StatusEvery: 50 * time.Millisecond}

	logFile := filepath.Join(logs, "WoWCombatLog-121326_120000.txt")
	w.script = func() {
		v, err := w.Call("shell.state")
		if err != nil {
			t.Fatal(err)
		}
		if st := v.(shell.State); st.Selected != "scout" || len(st.Apps) != 2 || st.Apps[0].ID != "scout" || st.Apps[1].ID != "ledger" {
			t.Fatalf("boot state %+v", st)
		}
		mustCall(t, w, "shell.select", "ledger")

		// 2. Scout (hidden) uploads A; Ledger (shown) receives it.
		appendLines(t, logFile, header()...)
		appendLines(t, logFile, hit(playerA, 0))
		eventually(t, "Scout uploads A while hidden", func() bool { return api.count("/v1/pings") >= 1 })
		eventually(t, "Ledger shows A", func() bool { return w.pushed("ledger", playerA) })

		// 3. Scout keeps uploading while hidden.
		pings := api.count("/v1/pings")
		appendLines(t, logFile, hit(playerA, 1))
		eventually(t, "a second upload while Scout is hidden", func() bool { return api.count("/v1/pings") > pings })
		pings = api.count("/v1/pings")
		appendLines(t, logFile, hit(playerA, 2))
		eventually(t, "a third upload while Scout is hidden", func() bool { return api.count("/v1/pings") > pings })

		// 4. Ledger hidden: it keeps sweeping and picks up B.
		mustCall(t, w, "shell.select", "scout")
		sweeps := api.count("/v1/sweep")
		eventually(t, "Ledger keeps sweeping while hidden", func() bool { return api.count("/v1/sweep") >= sweeps+5 })
		appendLines(t, logFile, hit(playerB, 0))
		eventually(t, "hidden Ledger receives B", func() bool { return w.pushed("ledger", playerB) })
		eventually(t, "and still sweeps after that", func() bool { return api.count("/v1/sweep") >= sweeps+10 })

		// 5. Scout's page poll answers; both apps healthy on their tiles.
		st, err := w.Call("scout.getStatus")
		if err != nil || !strings.Contains(fmt.Sprintf("%+v", st), "PingsSent:") {
			t.Fatalf("scout.getStatus %+v %v", st, err)
		}
		if n := api.errors.Load(); n != 0 {
			t.Fatalf("%d API answers were errors", n)
		}
		w.Terminate()
	}
	if code := boot.Run(nil, d); code != boot.ExitOK {
		t.Fatalf("exit %d stderr=%q", code, errOut.String())
	}
	if !w.Gone {
		t.Fatal("window not destroyed")
	}
	pings, sweeps := api.count("/v1/pings"), api.count("/v1/sweep")
	time.Sleep(200 * time.Millisecond)
	if api.count("/v1/pings") != pings || api.count("/v1/sweep") != sweeps {
		t.Fatal("work continued after Stop")
	}
	t.Logf("pings %d, sweeps %d, health %d", pings, sweeps, api.count("/v1/health"))
}

// TestWire_ScoutThenLedger: the production wiring order (tiles top to bottom; Scout is the default app).
func TestWire_ScoutThenLedger(t *testing.T) {
	testkit.TempHome(t)
	mods, err := modules()
	if err != nil {
		t.Fatal(err)
	}
	if len(mods) != 2 || mods[0].ID() != "scout" || mods[1].ID() != "ledger" {
		t.Fatalf("%v", mods)
	}
	if _, err := wire(func() (*ledger.Ledger, error) { return nil, fmt.Errorf("bad maps") }); err == nil {
		t.Fatal("a Ledger error must fail the wiring")
	}
}

// TestVersion_IsStampable: the release sets it with -ldflags "-X main.version=...".
func TestVersion_IsStampable(t *testing.T) {
	if version != "dev" {
		t.Fatalf("unstamped version %q", version)
	}
}

// --- local API

type localAPI struct {
	url, ingest, view string
	mu                sync.Mutex
	counts            map[string]int
	errors            atomic.Int64
}

func (a *localAPI) count(path string) int { a.mu.Lock(); defer a.mu.Unlock(); return a.counts[path] }

type statusRec struct {
	http.ResponseWriter
	code int
}

func (s *statusRec) WriteHeader(c int) { s.code = c; s.ResponseWriter.WriteHeader(c) }

func startAPI(t *testing.T) *localAPI {
	t.Helper()
	st, err := sqlitestore.Open(filepath.Join(t.TempDir(), "it.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	pepper := bytes.Repeat([]byte{7}, 32)
	a := &localAPI{counts: map[string]int{}}
	for _, k := range []struct {
		scope apiserver.Scope
		dst   *string
	}{{apiserver.ScopeIngest, &a.ingest}, {apiserver.ScopeView, &a.view}} {
		token, rec, err := apiserver.GenerateKey(k.scope, pepper, rand.Reader, time.Now(), 0)
		if err != nil {
			t.Fatal(err)
		}
		if err := st.Keys().Put(context.Background(), rec); err != nil {
			t.Fatal(err)
		}
		*k.dst = token
	}
	opts := apiserver.DefaultOptions()
	opts.RateLimitPerMin = 1_000_000 // Ledger sweeps every 20 ms here
	h, err := apiserver.New(apiserver.Deps{Store: st, Pepper: pepper, Opts: opts})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		a.counts[r.URL.Path]++
		a.mu.Unlock()
		rec := &statusRec{ResponseWriter: w, code: http.StatusOK}
		h.ServeHTTP(rec, r)
		if rec.code >= 400 {
			a.errors.Add(1)
			t.Logf("API %s %s -> %d", r.Method, r.URL.Path, rec.code)
		}
	}))
	t.Cleanup(srv.Close)
	a.url = srv.URL
	return a
}

// --- combat log

const (
	playerA = "Player-1-0000AAAA"
	playerB = "Player-1-0000BBBB"
)

func stamp(at time.Time) string { return at.UTC().Format("1/2/2006 15:04:05.000") + "-0" }

func header() []string {
	ts := stamp(time.Now().Add(-2 * time.Second))
	return []string{
		ts + `  COMBAT_LOG_VERSION,22,ADVANCED_LOG_ENABLED,1,BUILD_VERSION,1.60.1,PROJECT_ID,18`,
		ts + `  MAP_CHANGE,1426,"Dun Morogh",-3877.083252,-7160.416504,1802.083252,-3122.916504`,
	}
}

// hit is a hostile player's melee swing with an advanced-log position; step moves the player about 1% north.
func hit(guid string, step int) string {
	name := map[string]string{playerA: "Alpha", playerB: "Bravo"}[guid]
	x := -5370.61 + float64(step)*60
	return fmt.Sprintf(`%s  SWING_DAMAGE,%s,"%s-Realm-PvP-US",0x548,0x80000000,Creature-0-6835-0-11-1397-0000F38640,"Boar",0xa28,0x80000000,%s,0000000000000000,56,147,90,0,171,0,0,0,3,35,105,0,%.2f,-224.12,1426,1.8470,12,6,11,-1,1,0,0,0,nil,1,nil`,
		stamp(time.Now().Add(-time.Second)), guid, name, guid, x)
}

func appendLines(t *testing.T, path string, lines ...string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	if _, err := f.WriteString(strings.Join(lines, "\r\n") + "\r\n"); err != nil {
		t.Fatal(err)
	}
}

// --- window

// scriptWindow is a FakeWindow whose event loop is the test script.
type scriptWindow struct {
	*window.FakeWindow
	script func()
}

func (w *scriptWindow) Run() {
	w.FakeWindow.Run()
	if w.script != nil {
		w.script()
	}
}

// pushed reports whether a flushed push for module id carried text.
func (w *scriptWindow) pushed(id, text string) bool {
	for _, js := range w.EvalCalls() {
		if strings.Contains(js, `window.__shell.push("`+id+`",`) && strings.Contains(js, text) {
			return true
		}
	}
	return false
}

func mustCall(t *testing.T, w *scriptWindow, name string, args ...any) {
	t.Helper()
	if _, err := w.Call(name, args...); err != nil {
		t.Fatalf("%s: %v", name, err)
	}
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(15 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("timed out waiting: %s", what)
}
