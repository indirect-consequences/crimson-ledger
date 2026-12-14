package web

import (
	"strings"
	"testing"

	"crimsonledger/internal/ui/page"
)

// The module rules (ids, bindings, banned code) are checked with shelltest.CheckAssets in logger/module, next to the
// real bindings. Here: the two packagings of the one page.

func TestAssets_CarriesTheKeyFieldCSSIntoTheShadowRoot(t *testing.T) {
	a := Assets()
	if !strings.Contains(a.CSS, page.KeyfieldCSS()) || !strings.Contains(a.CSS, ":host{") {
		t.Fatal("module css lacks :host or the key field css")
	}
	rest := strings.ReplaceAll(a.JS, "window.__app.keyfield.mount(", "") // the shared key field is the one global
	if strings.Contains(rest, "document.") || strings.Contains(rest, "window.") {
		t.Error("module script reaches past api: use api.$ and api.call")
	}
}

// Scout has one packaging since M5: the module page inside the shell (no stand-alone window any more).
func TestAssets_IsTheOnlyPackaging(t *testing.T) {
	a := Assets()
	if a.Body != body || a.JS != js || !strings.HasPrefix(a.CSS, css) {
		t.Fatal("Assets must be the embedded page as is")
	}
	if strings.Contains(a.JS, "document") {
		t.Error("the module script must not reach the document (no stand-alone wrapper)")
	}
}

func TestAssets_PageHasNoExternalUrlsOrInnerHTML(t *testing.T) {
	a := Assets()
	html, _ := page.Build(a)
	all := strings.ReplaceAll(html+a.Body+a.CSS+a.JS, "http"+"://www.w3.org/2000/svg", "")
	for _, bad := range []string{"http://", "https://", "innerHTML", "eval(", "src=\"", "href=\""} {
		if strings.Contains(all, bad) {
			t.Errorf("page contains %q", bad)
		}
	}
}
