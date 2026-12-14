package shelltest

import (
	"regexp"
	"sort"
	"strings"
	"testing"

	"crimsonledger/internal/ui/page"
)

// fakeBody, fakeCSS and fakeJS are the page of every fake module. Both fakes declare the same top-level consts:
// that only works because the shell wraps each module in its own function scope.
const fakeBody = `<section class="fake"><h1 id="title">Fake</h1>` +
	`<input id="field"><button id="pingBtn" type="button">Ping</button><button id="slowBtn" type="button">Slow</button>` +
	`<button id="boomBtn" type="button">Boom</button><output id="out"></output>` +
	`<span id="tick"></span><span id="shows">0</span><span id="hides">0</span></section>`

const fakeCSS = `.fake{padding:16px}h1{color:#b91c1c}`

const fakeJS = `const field = api.$("field");
const out = api.$("out");
const shows = api.$("shows");
const hides = api.$("hides");
const tick = api.$("tick");
let nShow = 0, nHide = 0;
api.onShow(() => { nShow++; shows.textContent = String(nShow); });
api.onHide(() => { nHide++; hides.textContent = String(nHide); });
api.on("tick", (v) => { tick.textContent = String(v.n); });
api.$("pingBtn").addEventListener("click", () => {
  api.call("ping", field.value).then((r) => { out.textContent = r; }, (e) => { out.textContent = "error: " + e.message; });
});
api.$("slowBtn").addEventListener("click", () => { api.call("slow", 21).then((r) => { out.textContent = String(r); }); });
api.$("boomBtn").addEventListener("click", () => { api.call("boom").catch((e) => { out.textContent = "error: " + e.message; }); });
api.ns.mounts = (api.ns.mounts || 0) + 1;
api.ns.shown = () => api.shown();
`

// FakeAssets is the page of a well-behaved fake module.
func FakeAssets() page.Assets { return page.Assets{Body: fakeBody, CSS: fakeCSS, JS: fakeJS} }

// ThrowingAssets is a module page whose script throws while mounting.
func ThrowingAssets() page.Assets {
	return page.Assets{Body: `<p id="msg">never wired</p>`, JS: `throw new Error("mount failed");`}
}

// BrokenAssets is a module page whose script does not even parse.
func BrokenAssets() page.Assets {
	return page.Assets{Body: `<p id="msg">broken</p>`, JS: `this is not ( valid js`}
}

var (
	idAttr  = regexp.MustCompile(`id="([^"]+)"`)
	dollar  = regexp.MustCompile(`\$\("([^"]+)"\)`)
	apiCall = regexp.MustCompile(`api\.call\("([^"]+)"`)
)

// Banned is what no page script or body may contain (strict CSP and the hard page rules, plan section 2).
var Banned = []string{"innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function", "fetch(",
	"XMLHttpRequest", "EventSource", "WebSocket", "http://", "https://", `src="`, `href="`, `target="_blank`}

// CheckAssets applies the module page rules: every api.$("id") exists in the body, every binding the module registers
// is called through api.call and nothing else is, the body carries no script, style or template, and nothing banned.
func CheckAssets(t testing.TB, a page.Assets, bindings []string) {
	t.Helper()
	ids := map[string]bool{}
	for _, m := range idAttr.FindAllStringSubmatch(a.Body, -1) {
		ids[m[1]] = true
	}
	for _, m := range dollar.FindAllStringSubmatch(a.JS, -1) {
		if !ids[m[1]] {
			t.Errorf("script uses #%s, which the body does not have", m[1])
		}
	}
	bound := map[string]bool{}
	for _, b := range bindings {
		bound[b] = true
		if !strings.Contains(a.JS, `api.call("`+b+`"`) {
			t.Errorf("binding %s is never called by the page", b)
		}
	}
	for _, m := range apiCall.FindAllStringSubmatch(a.JS, -1) {
		if !bound[m[1]] {
			t.Errorf("page calls %s, which the module does not bind", m[1])
		}
	}
	lowerBody := strings.ToLower(a.Body)
	for _, tag := range []string{"<script", "<style", "<template", "</template"} {
		if strings.Contains(lowerBody, tag) {
			t.Errorf("body contains %s", tag)
		}
	}
	for _, src := range []string{a.Body, a.CSS, a.JS} {
		clean := strings.ReplaceAll(src, `"http" + "://www.w3.org/2000/svg"`, "")
		for _, bad := range Banned {
			if strings.Contains(clean, bad) {
				t.Errorf("page contains %q", bad)
			}
		}
	}
}

// Names returns the keys of m sorted, for binding lists.
func Names(ms ...map[string]any) []string {
	var out []string
	for _, m := range ms {
		for k := range m {
			out = append(out, k)
		}
	}
	sort.Strings(out)
	return out
}
