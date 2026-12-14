// Package web holds Crimson Scout's page: one body, one stylesheet, one script, embedded in the binary. The page
// follows the shell's module contract (docs/plans/merge-apps.md section 10): app.js is the body of
// function (root, api) and reaches the DOM and Go only through api.
package web

import (
	_ "embed" // the page assets

	"crimsonledger/internal/ui/page"
)

//go:embed index.html
var body string

//go:embed app.css
var css string

//go:embed app.js
var js string

// Assets returns Scout's module page for the shell: Body for its shadow root, CSS scoped to that root (plus the
// shared key field's stylesheet, which the document head's copy cannot reach) and JS for the module wrapper.
func Assets() page.Assets { return page.Assets{Body: body, CSS: css + page.KeyfieldCSS(), JS: js} }
