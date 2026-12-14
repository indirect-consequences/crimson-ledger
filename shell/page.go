package shell

import (
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"crimsonledger/internal/ui/page"
	"crimsonledger/shell/web"
)

// ModuleAssets is one module's page parts for BuildPage.
type ModuleAssets struct {
	ID     string
	Assets page.Assets // Body: markup for the shadow root; CSS: scoped to it; JS: the body of function (root, api)
}

// BuildPage makes the one document the window shows: page.Build (same CSP and nonce rules as every app) of the
// shell's assets plus one inert <template id="tpl-<id>"> per module, then one nonced script element per module
//
//	window.__shell.style("<id>", "<css as a JSON string>");
//	window.__shell.register("<id>", function (root, api) {
//	"use strict";
//	<module JS>
//	});
//
// and finally window.__shell.boot(). Separate script elements mean a module that fails to parse loses only itself.
func BuildPage(mods []ModuleAssets) (html, nonce string, err error) {
	if len(mods) == 0 {
		return "", "", errors.New("shell: no modules to put on the page")
	}
	shellAssets := web.Assets()
	var bodyB strings.Builder
	bodyB.WriteString(shellAssets.Body)
	seen := map[string]bool{}
	for _, m := range mods {
		if !idPattern.MatchString(m.ID) || seen[m.ID] {
			return "", "", fmt.Errorf("shell: bad or repeated module id %q", m.ID)
		}
		seen[m.ID] = true
		lower := strings.ToLower(m.Assets.Body)
		for _, tag := range []string{"<template", "</template", "<script", "<style"} {
			if strings.Contains(lower, tag) {
				return "", "", fmt.Errorf("shell: %s: body must not contain %s", m.ID, tag)
			}
		}
		bodyB.WriteString(`<template id="tpl-` + m.ID + `">` + m.Assets.Body + `</template>`)
	}
	html, nonce = page.Build(page.Assets{Body: bodyB.String(), CSS: shellAssets.CSS, JS: shellAssets.JS})
	var tail strings.Builder
	for _, m := range mods {
		css, err := json.Marshal(m.Assets.CSS) // escapes <, > and &, so the CSS cannot end the script
		if err != nil {
			return "", "", err
		}
		id := strconv.Quote(m.ID)
		js := `window.__shell.style(` + id + `, ` + string(css) + `);` + "\n" +
			`window.__shell.register(` + id + `, function (root, api) {` + "\n\"use strict\";\n" + m.Assets.JS + "\n});\n"
		tail.WriteString(page.ScriptTag(js, nonce))
	}
	tail.WriteString(page.ScriptTag(`window.__shell.boot();`, nonce))
	i := strings.LastIndex(html, "</body>")
	return html[:i] + tail.String() + html[i:], nonce, nil
}

// Page builds the document from the registered modules in registry order. A module whose Assets panics is marked
// Error and gets an empty mount (its tile still shows, with the error dot).
func (s *Shell) Page() (html, nonce string, err error) {
	var mods []ModuleAssets
	for _, e := range s.mods {
		var a page.Assets
		if !e.guard("assets", func() { a = e.m.Assets() }) {
			a = page.Assets{}
		}
		mods = append(mods, ModuleAssets{ID: e.id, Assets: a})
	}
	return BuildPage(mods)
}
