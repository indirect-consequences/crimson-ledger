package shell_test

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"crimsonledger/internal/ui/page"
	"crimsonledger/internal/ui/window"
	"crimsonledger/shell"
	"crimsonledger/shell/shelltest"
	"crimsonledger/shell/web"
)

// Page builder, validated on paper:
//
//	BuildPage(mods): body = shell body + one <template id="tpl-<id>"> per module (its markup, inert until mounted)
//	                 html, nonce = page.Build(shell css, shell js, body)       // same CSP and nonce as every app
//	                 before </body>: per module its own nonced <script>:
//	                     window.__shell.style(id, <css as JSON string>);
//	                     window.__shell.register(id, function (root, api) { "use strict"; <module js> });
//	                 then <script>window.__shell.boot();</script>
//	a syntax error in one module's script only loses that module (separate script elements)

var update = flag.Bool("update", false, "rewrite web/testdata/page.html")

func fixtureMods() []shell.ModuleAssets {
	return []shell.ModuleAssets{
		{ID: "scout", Assets: shelltest.FakeAssets()},
		{ID: "ledger", Assets: shelltest.FakeAssets()},
		{ID: "boom", Assets: shelltest.ThrowingAssets()},
		{ID: "bad", Assets: shelltest.BrokenAssets()},
	}
}

func build(t *testing.T, mods []shell.ModuleAssets) (string, string) {
	t.Helper()
	html, nonce, err := shell.BuildPage(mods)
	if err != nil {
		t.Fatal(err)
	}
	return html, nonce
}

func TestBuildPage_SameStrictCSPAsEveryApp(t *testing.T) {
	html, nonce := build(t, fixtureMods()[:2])
	csp := "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce +
		"'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
	if !strings.Contains(html, `content="`+csp+`"`) {
		t.Fatal("CSP differs from page.Build's")
	}
	for _, m := range regexp.MustCompile(`<(script|style)([^>]*)>`).FindAllStringSubmatch(html, -1) {
		if m[2] != ` nonce="`+nonce+`"` {
			t.Errorf("<%s%s> without the page nonce", m[1], m[2])
		}
	}
	// keyfield + shell, then scout, ledger and boot
	if n := strings.Count(html, "<script"); n != 5 {
		t.Fatalf("%d script elements", n)
	}
}

func TestBuildPage_OneTemplateAndOneScopedScriptPerModule(t *testing.T) {
	html, _ := build(t, fixtureMods()[:2])
	for _, id := range []string{"scout", "ledger"} {
		if !strings.Contains(html, `<template id="tpl-`+id+`"><section class="fake">`) {
			t.Errorf("no template for %s", id)
		}
		if !strings.Contains(html, `window.__shell.register("`+id+`", function (root, api) {`+"\n\"use strict\";\n") {
			t.Errorf("no scoped wrapper for %s", id)
		}
		if !strings.Contains(html, `window.__shell.style("`+id+`", ".fake{padding:16px}h1{color:#b91c1c}");`) {
			t.Errorf("css of %s not passed as a JSON string", id)
		}
	}
	if !strings.HasSuffix(html, `<script nonce="`+nonceOf(html)+`">window.__shell.boot();</script></body></html>`) {
		t.Fatal("boot is not the last script")
	}
	if strings.Contains(html, `<style nonce="`+nonceOf(html)+`">.fake`) {
		t.Fatal("module css leaked into the document head; it belongs in the shadow root")
	}
}

func nonceOf(html string) string {
	return regexp.MustCompile(`'nonce-([^']+)'`).FindStringSubmatch(html)[1]
}

func TestBuildPage_RejectsBadModules(t *testing.T) {
	cases := map[string][]shell.ModuleAssets{
		"template close": {{ID: "scout", Assets: page.Assets{Body: `<p></template><script>`}}},
		"script in body": {{ID: "scout", Assets: page.Assets{Body: `<script>alert(1)</script>`}}},
		"bad id":         {{ID: "Sc out", Assets: shelltest.FakeAssets()}},
		"duplicate id":   {{ID: "scout", Assets: shelltest.FakeAssets()}, {ID: "scout", Assets: shelltest.FakeAssets()}},
		"no modules":     {},
	}
	for name, mods := range cases {
		if _, _, err := shell.BuildPage(mods); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestBuildPage_ModuleScriptCannotCloseItsTag(t *testing.T) {
	a := shelltest.FakeAssets()
	a.JS += `var s = "</script><script>alert(1)//";`
	a.CSS += `/* </style> */`
	html, _ := build(t, []shell.ModuleAssets{{ID: "scout", Assets: a}})
	if strings.Contains(html, `</script><script>alert`) {
		t.Fatal("module script closed its own element")
	}
}

func TestShellPage_UsesTheRegisteredModules(t *testing.T) {
	w := window.NewFake()
	s, err := shell.New(w, opts(store(""), &logBuf{}), shelltest.Scout(), shelltest.Ledger())
	if err != nil {
		t.Fatal(err)
	}
	html, _, err := s.Page()
	if err != nil {
		t.Fatal(err)
	}
	if strings.Index(html, `tpl-scout`) > strings.Index(html, `tpl-ledger`) {
		t.Fatal("templates not in registry order")
	}
}

func TestShellPage_AssetsPanicIsolatesTheModule(t *testing.T) {
	w := window.NewFake()
	ledger := shelltest.Ledger()
	ledger.Panic["Assets"] = true
	s, err := shell.New(w, opts(store(""), &logBuf{}), shelltest.Scout(), ledger)
	if err != nil {
		t.Fatal(err)
	}
	html, _, err := s.Page()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(html, `tpl-scout`) || statusOf(state(t, w), "ledger") != shell.StatusError {
		t.Fatal("ledger's panic was not contained")
	}
}

// --- page rules (same as viewer/web/web_test.go, applied to the shell's own assets)

func TestShellAssets_NoUnsafeCodeNoURLs(t *testing.T) {
	html, _ := build(t, fixtureMods()[:2])
	clean := strings.ReplaceAll(html, `"http" + "://www.w3.org/2000/svg"`, "")
	for _, bad := range shelltest.Banned {
		if strings.Contains(clean, bad) {
			t.Errorf("page contains %q", bad)
		}
	}
}

func TestShellAssets_EveryIDTheScriptUsesExists(t *testing.T) {
	a := web.Assets()
	ids := map[string]bool{}
	for _, m := range regexp.MustCompile(`id="([^"]+)"`).FindAllStringSubmatch(a.Body, -1) {
		ids[m[1]] = true
	}
	uses := regexp.MustCompile(`\$\("([^"]+)"\)`).FindAllStringSubmatch(a.JS, -1)
	if len(uses) == 0 {
		t.Fatal("no $() lookups found; the check is not checking anything")
	}
	for _, m := range uses {
		if !ids[m[1]] {
			t.Errorf("shell.js uses #%s, which index.html does not have", m[1])
		}
	}
}

func TestShellAssets_EveryShellBindingIsUsedAndNoOther(t *testing.T) {
	a := web.Assets()
	for _, b := range []string{"shell.state", "shell.select"} {
		if !strings.Contains(a.JS, `window["`+b+`"]`) {
			t.Errorf("shell.js never calls %s", b)
		}
	}
	for _, m := range regexp.MustCompile(`window\["([a-z]+\.[A-Za-z]+)"\]`).FindAllStringSubmatch(a.JS, -1) {
		if m[1] != "shell.state" && m[1] != "shell.select" {
			t.Errorf("shell.js calls unknown binding %s", m[1])
		}
	}
	w := window.NewFake()
	if _, err := shell.New(w, opts(store(""), &logBuf{}), shelltest.Scout()); err != nil {
		t.Fatal(err)
	}
	for _, b := range []string{"shell.state", "shell.select"} {
		if !w.Has(b) {
			t.Errorf("Go does not bind %s", b)
		}
	}
}

func TestShellAssets_BarIsAlwaysVisibleVerticalTablist(t *testing.T) {
	a := web.Assets()
	if !strings.Contains(a.Body, `role="tablist"`) || !strings.Contains(a.Body, `aria-orientation="vertical"`) {
		t.Fatal("bar is not a vertical tablist")
	}
	css := strings.ReplaceAll(a.CSS, " ", "")
	if regexp.MustCompile(`\.bar[^{]*\{[^}]*display:none`).MatchString(css) || strings.Contains(a.Body, "hidden") {
		t.Fatal("something can hide the bar")
	}
	for _, want := range []string{"prefers-color-scheme:dark", "width:44px", "height:44px", "width:3px", "var(--accent)"} {
		if !strings.Contains(css, want) {
			t.Errorf("css lacks %s", want)
		}
	}
	for _, bad := range []string{"close", "Close", "menu", "×"} {
		if strings.Contains(a.Body, bad) || strings.Contains(a.JS, `"`+bad) {
			t.Errorf("bar markup or script mentions %q", bad)
		}
	}
}

func TestFakeModules_FollowTheModulePageRules(t *testing.T) {
	w := window.NewFake()
	sc := shelltest.Scout()
	s, err := shell.New(w, opts(store(""), &logBuf{}), sc)
	if err != nil {
		t.Fatal(err)
	}
	shelltest.CheckAssets(t, sc.Assets(), s.Bindings("scout"))
}

func TestPageScriptsParse(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not installed")
	}
	html, _ := build(t, fixtureMods()[:3]) // the "bad" fake is broken on purpose
	dir := t.TempDir()
	for i, s := range regexp.MustCompile(`(?s)<script[^>]*>(.*?)</script>`).FindAllStringSubmatch(html, -1) {
		f := filepath.Join(dir, fmt.Sprintf("s%d.js", i))
		if err := os.WriteFile(f, []byte(s[1]), 0o600); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command("node", "--check", f).CombinedOutput(); err != nil {
			t.Errorf("script %d does not parse: %s", i, out)
		}
	}
}

// TestPageFixture keeps web/testdata/page.html (what the node tests load) equal to what BuildPage makes from the
// fakes. The nonce is replaced by a constant. Run with -update after changing the shell assets or the fakes.
func TestPageFixture(t *testing.T) {
	html, nonce := build(t, fixtureMods())
	// checkouts may carry CRLF (keyfield.js), so compare and store with LF only
	html = strings.ReplaceAll(strings.ReplaceAll(html, nonce, "FIXTURE-NONCE"), "\r\n", "\n") + "\n"
	path := filepath.Join("web", "testdata", "page.html")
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
		t.Fatalf("%v (run go test ./shell -run TestPageFixture -update)", err)
	}
	if strings.ReplaceAll(string(got), "\r\n", "\n") != html {
		t.Fatal("web/testdata/page.html is stale: run go test ./shell -run TestPageFixture -update")
	}
}

// TestSmoke_RealShellPageInNode runs the page and the shell.state JSON of a real Shell (fake modules) through the fake
// DOM: Go's JSON names must match what shell.js reads, and the first app, mounting and switching must work end to end.
func TestSmoke_RealShellPageInNode(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not installed")
	}
	w := window.NewFake()
	ledger := shelltest.Ledger()
	ledger.SetStatus(shell.StatusWarn)
	s, err := shell.New(w, opts(store(""), &logBuf{}), shelltest.Scout(), ledger)
	if err != nil {
		t.Fatal(err)
	}
	html, _, err := s.Page()
	if err != nil {
		t.Fatal(err)
	}
	st, err := s.State()
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(st)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	hp, sp := filepath.Join(dir, "page.html"), filepath.Join(dir, "state.json")
	if err := os.WriteFile(hp, []byte(html), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sp, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	out, err := exec.Command("node", filepath.Join("web", "smoke.mjs"), hp, sp).CombinedOutput()
	if err != nil {
		t.Fatalf("smoke failed: %s", out)
	}
	var seen struct {
		Tiles        []string `json:"tiles"`
		First        string   `json:"first"`
		ScriptErrors int      `json:"scriptErrors"`
		Mounted      []string `json:"mounted"`
		SwitchMs     float64  `json:"switchMs"`
		AfterClick   struct {
			Selected                string
			LedgerShown, ScoutShown bool
		} `json:"afterClick"`
		AfterCtrl1  string            `json:"afterCtrl1"`
		FieldKept   string            `json:"fieldKept"`
		Dots        map[string]string `json:"dots"`
		SelectCalls []string          `json:"selectCalls"`
	}
	if err := json.Unmarshal(out, &seen); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	t.Logf("smoke: %s", out)
	switch {
	case strings.Join(seen.Tiles, ",") != "scout,ledger" || seen.First != "scout" || seen.ScriptErrors != 0:
		t.Fatalf("boot: %+v", seen)
	case strings.Join(seen.Mounted, ",") != "scout,ledger":
		t.Fatalf("not every app mounted: %v", seen.Mounted)
	case seen.AfterClick.Selected != "ledger" || !seen.AfterClick.LedgerShown || seen.AfterClick.ScoutShown || seen.SwitchMs > 50:
		t.Fatalf("switch: %+v in %.2f ms", seen.AfterClick, seen.SwitchMs)
	case seen.AfterCtrl1 != "scout" || seen.FieldKept != "kept":
		t.Fatalf("ctrl+1 / kept text: %+v", seen)
	case seen.Dots["scout"] != "ok" || seen.Dots["ledger"] != "warn":
		t.Fatalf("dots %v", seen.Dots)
	case strings.Join(seen.SelectCalls, ",") != "ledger,scout":
		t.Fatalf("shell.select calls %v", seen.SelectCalls)
	}
}

// The *.test.mjs files are not run by anything else, so run them here.
func TestJSSuites(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not installed")
	}
	cmd := exec.Command("node", "--test")
	cmd.Dir = "web"
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Errorf("node --test in shell/web failed:\n%s", out)
	}
}
