// Package web holds the shell's own page parts: the app bar markup, its stylesheet and shell.js (the mount, switch,
// keyboard and push runtime). shell.BuildPage combines them with the modules' assets.
package web

import (
	_ "embed" // the page assets

	"crimsonledger/internal/ui/page"
)

//go:embed index.html
var body string

//go:embed shell.css
var css string

//go:embed shell.js
var js string

// Assets returns the shell's page parts for page.Build.
func Assets() page.Assets { return page.Assets{Body: body, CSS: css, JS: js} }
