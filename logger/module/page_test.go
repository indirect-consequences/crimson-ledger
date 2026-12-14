package module

import (
	"context"
	"encoding/json"
	"flag"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var update = flag.Bool("update", false, "rewrite logger/web/testdata/page.html")

// TestPageFixture keeps logger/web/testdata/page.html (what logger/web/scout.test.mjs loads) equal to the page the
// real Shell builds from the real Scout module and the shell's fake Ledger. The nonce is replaced by a constant.
// Run `go test ./logger/module -run TestPageFixture -update` after changing logger/web or the shell page.
func TestPageFixture(t *testing.T) {
	m := newHarness(t, false).module(t)
	s, _, _ := inShell(t, m, time.Hour)
	html, nonce, err := s.Page()
	if err != nil {
		t.Fatal(err)
	}
	html = strings.ReplaceAll(strings.ReplaceAll(html, nonce, "FIXTURE-NONCE"), "\r\n", "\n") + "\n"
	path := filepath.Join("..", "web", "testdata", "page.html")
	if *update {
		if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(html), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	got, err := os.ReadFile(path) // #nosec G304 -- fixed test path
	if err != nil {
		t.Fatalf("%v (run go test ./logger/module -run TestPageFixture -update)", err)
	}
	if strings.ReplaceAll(string(got), "\r\n", "\n") != html {
		t.Fatal("logger/web/testdata/page.html is stale: run go test ./logger/module -run TestPageFixture -update")
	}
}

// TestJSSuites runs logger/web/*.test.mjs (the Scout page inside the real shell page, in the shell's fake DOM).
func TestJSSuites(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not installed")
	}
	cmd := exec.Command("node", "--test")
	cmd.Dir = filepath.Join("..", "web")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Errorf("node --test in logger/web failed:\n%s", out)
	}
}

// TestSmoke_RealScoutInNode: the real Shell with the real Scout module (auto started, reading lines) and a fake
// Ledger; the page it builds runs in the shell's fake DOM with Scout's bindings answered by the real Go results.
func TestSmoke_RealScoutInNode(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not installed")
	}
	h := newHarness(t, true)
	m := h.module(t)
	s, w, _ := inShell(t, m, time.Hour)
	if err := s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Stop(context.Background()) }()
	h.feed <- "a line"
	eventually(t, "uploading", func() bool { return appStatus(t, m).Lines == 1 })
	html, _, err := s.Page()
	if err != nil {
		t.Fatal(err)
	}
	st, err := s.State()
	if err != nil {
		t.Fatal(err)
	}
	answers := map[string]any{}
	for _, n := range []string{"loadSettings", "getStatus", "defaultLogsDir"} {
		v, err := w.Call("scout." + n)
		if err != nil {
			t.Fatal(err)
		}
		answers["scout."+n] = v
	}
	dir := t.TempDir()
	write := func(name string, v any) string {
		p := filepath.Join(dir, name)
		var raw []byte
		if s, ok := v.(string); ok {
			raw = []byte(s)
		} else if raw, err = json.Marshal(v); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, raw, 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	out, err := exec.Command("node", filepath.Join("..", "web", "smoke.mjs"), write("page.html", html), write("state.json", st), write("answers.json", answers)).CombinedOutput()
	if err != nil {
		t.Fatalf("smoke failed: %s", out)
	}
	t.Logf("smoke: %s", out)
	var seen struct {
		ScriptErrors     int      `json:"scriptErrors"`
		Logged           []string `json:"logged"`
		First, State     string
		Lines, ServerURL string
		KeyMasked        bool `json:"keyMasked"`
		PollsWhileHidden int  `json:"pollsWhileHidden"`
		ScoutShown       bool `json:"scoutShown"`
	}
	if err := json.Unmarshal(out, &seen); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	if seen.ScriptErrors != 0 || len(seen.Logged) != 0 || seen.First != "scout" || seen.State != "Uploading" || seen.Lines != "1" ||
		seen.ServerURL != "https://x.example" || !seen.KeyMasked || seen.PollsWhileHidden != 3 || seen.ScoutShown {
		t.Fatalf("smoke saw %+v", seen)
	}
	if strings.Contains(string(out), canaryKey) {
		t.Fatal("the key reached the page")
	}
}
