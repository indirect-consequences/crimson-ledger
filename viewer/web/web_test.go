package web

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"crimsonledger/internal/ui/page"
)

func TestAssets_EveryElementTheScriptUsesExists(t *testing.T) {
	ids := map[string]bool{}
	for _, m := range regexp.MustCompile(`id="([^"]+)"`).FindAllStringSubmatch(body, -1) {
		ids[m[1]] = true
	}
	// $("x") and the key field's id argument (mounted with { $: api.$ }).
	for _, m := range regexp.MustCompile(`\$\("([^"]+)"\)|\.mount\("([^"]+)",`).FindAllStringSubmatch(appJS, -1) {
		if id := m[1] + m[2]; !ids[id] {
			t.Errorf("app.js uses #%s, which index.html does not have", id)
		}
	}
	if !strings.HasPrefix(strings.TrimSpace(body), `<div id="app" class="app">`) {
		t.Error("the body must be wrapped in #app, the element that carries theme, scale and density")
	}
}

// bindings are the functions the Ledger module binds (viewer/module registers them as "ledger.<fn>"). setVisible is
// not one: the merged app never pauses polling.
var bindings = []string{"loadSettings", "saveSettings", "revealKey", "generateKey", "connect", "setRuleset", "getCharts", "getLayers", "getWowStatus", "getMap",
	"search", "getTrail", "getBounty", "copyTarget", "getView", "saveView", "testViewer", "getAppearance", "saveAppearance", "resetAppearance"}

func TestAssets_BoundFunctionsAreTheOnesTheAppBinds(t *testing.T) {
	bound := map[string]bool{}
	for _, fn := range bindings {
		bound[fn] = true
		if !strings.Contains(appJS, `api.call("`+fn+`"`) {
			t.Errorf("page never calls %s", fn)
		}
	}
	for _, m := range regexp.MustCompile(`api\.call\("([^"]+)"`).FindAllStringSubmatch(appJS, -1) {
		if !bound[m[1]] {
			t.Errorf("page calls %s, which is not bound", m[1])
		}
	}
}

// Inside a shadow root the document is the shell's: no lookups there, no global bindings, no theming of <html>/<body>.
func TestAssets_ModuleNeverReachesIntoTheShellDocument(t *testing.T) {
	js := moduleJS()
	for _, bad := range []string{"document.getElementById", "document.querySelector", "document.documentElement", "document.body",
		"window.__app.onUpdate", "window.setVisible", "visibilitychange", "window.getView", "window.connect"} {
		if strings.Contains(js, bad) {
			t.Errorf("module script contains %q", bad)
		}
	}
	for _, m := range regexp.MustCompile(`window\.(\w+)\(`).FindAllStringSubmatch(appJS, -1) {
		if m[1] != "matchMedia" && m[1] != "addEventListener" {
			t.Errorf("app.js calls window.%s: use api.call", m[1])
		}
	}
	for _, sel := range []string{":root", "html", "body"} {
		if regexp.MustCompile(`(^|[\s,}])` + regexp.QuoteMeta(sel) + `[\s,{.:\[]`).MatchString(css) {
			t.Errorf("app.css selects %s, which a shadow root cannot reach", sel)
		}
	}
	if !strings.Contains(css, ":host") || !strings.Contains(css, "prefers-color-scheme:dark") {
		t.Error("app.css must size the host and follow prefers-color-scheme")
	}
}

func TestAssets_TheAppearanceTabHasNoColourTableOfItsOwn(t *testing.T) {
	// Presets live in Go (config.Presets) and reach the page through getAppearance; a second copy in JS would drift.
	for name, src := range map[string]string{"style.js": styleJS, "appearance.js": appearanceJS, "app.js": appJS} {
		for _, hex := range []string{"#3b82f6", "#ef4444", "#0072b2", "#00ffff"} {
			if strings.Contains(src, hex) {
				t.Errorf("%s hard-codes preset colour %s", name, hex)
			}
		}
	}
}

func TestAssets_NoLocalWebsiteNoUnsafeCode(t *testing.T) {
	a := Assets()
	html, _ := page.Build(a)
	clean := strings.ReplaceAll(a.Body+a.CSS+a.JS+html, "http"+"://www.w3.org/2000/svg", "")
	for _, bad := range []string{"http://", "https://", "innerHTML", "eval(", "new Function", "fetch(", "EventSource", "127.0.0.1", "src=\"", "href=\"", "target=\"_blank"} {
		if strings.Contains(clean, bad) {
			t.Errorf("page contains %q", bad)
		}
	}
}

func TestAssets_PageScriptParses(t *testing.T) {
	// A duplicate const or any syntax error in the joined script stops every handler from attaching.
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not installed")
	}
	// The module script exactly as the shell wraps it, and every script page.Build adds around a page (key field).
	scripts := []string{"(function (root, api) {\n\"use strict\";\n" + Assets().JS + "\n})"}
	html, _ := page.Build(Assets())
	for _, s := range regexp.MustCompile(`(?s)<script[^>]*>(.*?)</script>`).FindAllStringSubmatch(html, -1) {
		scripts = append(scripts, "(function(){"+s[1]+"\n})")
	}
	dir := t.TempDir()
	for i, s := range scripts {
		f := filepath.Join(dir, fmt.Sprintf("s%d.js", i))
		if err := os.WriteFile(f, []byte(s), 0o600); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command("node", "--check", f).CombinedOutput(); err != nil {
			t.Errorf("script %d does not parse: %s", i, out)
		}
	}
}

// The *.test.mjs files (pure logic and the page driven through a fake DOM) are not run by anything else, so run them here.
func TestJSSuites(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not installed")
	}
	for _, dir := range []string{".", "../../internal/ui/page"} {
		cmd := exec.Command("node", "--test")
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Errorf("node --test in %s failed:\n%s", dir, out)
		}
	}
}
