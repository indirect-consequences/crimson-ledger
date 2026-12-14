package module_test

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"crimsonledger/internal/domain"
)

// Ledger: smoke of the real code, written before it ran: a real shell.Shell with the shelltest Scout fake and the real
// Ledger module (fake API client) builds the page; Go answers Ledger's boot calls through the real prefixed bindings;
// the poller's first update is taken from the shell's real flush Eval; node boots the page (viewer/web/smoke.mjs),
// applies that Eval while Ledger is hidden, then switches apps. Expected: no script errors, Scout first, Ledger mounted
// hidden and calling only "ledger.*" bindings, hidden DOM current with zero paints and no image fetch, one click paints
// at once, Ctrl+1 back to Scout, H ignored while hidden, nothing logged.
func TestSmoke_LedgerInTheRealShellInNode(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not installed")
	}
	r := newRig(t, "k")
	r.c.set(func(c *client) {
		c.contacts = []domain.SweepContact{{GUID: "Player-1-0A0B0C0D", Name: "Smoke Hostile", Reaction: "hostile", LastSeen: 1 << 40, MapID: 1429, X: 70, Y: 60, Kind: "exact"}}
	})
	if err := r.s.Select("scout"); err != nil { // the default app, selected before the page boots
		t.Fatal(err)
	}
	html, _, err := r.s.Page()
	if err != nil {
		t.Fatal(err)
	}
	st, _ := r.s.State() // what the page's shell.state returns; it also opens the push channel
	if err := r.s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	var push string
	waitFor(t, "the first Ledger push", func() bool {
		for _, js := range r.w.EvalCalls() {
			if strings.Contains(js, `"ledger","update"`) && strings.Contains(js, "Smoke Hostile") {
				push = js
				return true
			}
		}
		return false
	})
	answers := map[string]any{"shell.state": st, "shell.select": true}
	for _, call := range [][]any{{"ledger.getView"}, {"ledger.getAppearance"}, {"ledger.connect"}, {"ledger.getCharts"}, {"ledger.getLayers"}, {"ledger.getWowStatus"}, {"ledger.getMap", "Elwynn Forest"}} {
		v, err := r.w.Call(call[0].(string), call[1:]...)
		if err != nil {
			t.Fatalf("%s: %v", call[0], err)
		}
		answers[call[0].(string)] = v
	}
	dir := t.TempDir()
	files := map[string][]byte{"page.html": []byte(html), "push.js": []byte(push)}
	if files["answers.json"], err = json.Marshal(answers); err != nil {
		t.Fatal(err)
	}
	for name, b := range files {
		if err := os.WriteFile(filepath.Join(dir, name), b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	out, err := exec.Command("node", filepath.Join("..", "web", "smoke.mjs"), filepath.Join(dir, "page.html"), filepath.Join(dir, "answers.json"),
		filepath.Join(dir, "push.js")).CombinedOutput()
	if err != nil {
		t.Fatalf("smoke failed: %s", out)
	}
	t.Logf("smoke: %s", out)
	var seen struct {
		ScriptErrors      []string `json:"scriptErrors"`
		First             string   `json:"first"`
		LedgerMounted     bool     `json:"ledgerMounted"`
		LedgerShownAtBoot bool     `json:"ledgerShownAtBoot"`
		BootCalls         []string `json:"bootCalls"`
		Unprefixed        []string `json:"unprefixed"`
		Hidden            struct {
			Rows    []string `json:"rows"`
			Dot     string   `json:"dot"`
			Painted int      `json:"painted"`
			GetMap  int      `json:"getMap"`
		} `json:"hidden"`
		SwitchMs float64 `json:"switchMs"`
		Shown    struct {
			Selected      string `json:"selected"`
			Ledger, Scout bool
			PaintedOnShow int `json:"paintedOnShow"`
		} `json:"shown"`
		GetMapAfterShow            []string `json:"getMapAfterShow"`
		AfterCtrl1                 string   `json:"afterCtrl1"`
		TrailsUnchangedWhileHidden bool     `json:"trailsUnchangedWhileHidden"`
		Logged                     []string `json:"logged"`
	}
	if err := json.Unmarshal(out, &seen); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	switch {
	case len(seen.ScriptErrors) != 0 || len(seen.Logged) != 0:
		t.Fatalf("errors: %v %v", seen.ScriptErrors, seen.Logged)
	case seen.First != "scout" || !seen.LedgerMounted || seen.LedgerShownAtBoot:
		t.Fatalf("boot: %+v", seen)
	case !slices.Equal(seen.BootCalls, []string{"ledger.connect", "ledger.getAppearance", "ledger.getCharts", "ledger.getLayers", "ledger.getView", "ledger.getWowStatus"}) || len(seen.Unprefixed) != 0:
		t.Fatalf("boot calls %v, unprefixed globals %v", seen.BootCalls, seen.Unprefixed)
	case !slices.Equal(seen.Hidden.Rows, []string{"Smoke Hostile"}) || seen.Hidden.Dot != "dot ok" || seen.Hidden.Painted != 0 || seen.Hidden.GetMap != 0:
		t.Fatalf("hidden: %+v", seen.Hidden)
	case seen.Shown.Selected != "ledger" || !seen.Shown.Ledger || seen.Shown.Scout || seen.Shown.PaintedOnShow == 0 || seen.SwitchMs > 50:
		t.Fatalf("show: %+v in %.2f ms", seen.Shown, seen.SwitchMs)
	case !slices.Equal(seen.GetMapAfterShow, []string{"Elwynn Forest"}):
		t.Fatalf("map image after show: %v", seen.GetMapAfterShow)
	case seen.AfterCtrl1 != "scout" || !seen.TrailsUnchangedWhileHidden:
		t.Fatalf("keys: %+v", seen)
	}
}
