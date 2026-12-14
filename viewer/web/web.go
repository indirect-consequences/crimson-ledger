// Package web holds Ledger's page: markup, one stylesheet and the scripts, embedded in the binary.
//
// The page is a shell module (docs/plans/merge-apps.md section 10): Assets().Body is markup for a shadow root,
// Assets().CSS is scoped to it and Assets().JS is the body of function (root, api). Each library (style.js ...
// appearance.js) keeps its own scope and writes to api.ns; app.js comes last and wires them together.
package web

import (
	_ "embed" // the page assets
	"strings"

	"crimsonledger/internal/ui/page"
)

//go:embed index.html
var body string

//go:embed app.css
var css string

//go:embed style.js
var styleJS string

//go:embed tracks.js
var tracksJS string

//go:embed appearance.js
var appearanceJS string

//go:embed radar.js
var radarJS string

//go:embed list.js
var listJS string

//go:embed panels.js
var panelsJS string

//go:embed world.js
var worldJS string

//go:embed app.js
var appJS string

// libs in load order; app.js (which wires them) follows.
var libs = []string{styleJS, tracksJS, radarJS, listJS, panelsJS, worldJS, appearanceJS}

// moduleJS is the module's script: every library in its own function scope with a "window" whose __app is api.ns
// (so the libraries stay plain files the pure tests can load), then app.js. viewer/web/domfake.mjs joins the same way.
func moduleJS() string {
	var b strings.Builder
	for _, src := range libs {
		b.WriteString("(function (window) {\n" + src + "\n})({ __app: api.ns });\n")
	}
	b.WriteString(appJS)
	return b.String()
}

// Assets returns the module page for the shell (see the package comment). The caller adds page.KeyfieldCSS().
func Assets() page.Assets {
	return page.Assets{Body: body, CSS: css, JS: moduleJS()}
}
