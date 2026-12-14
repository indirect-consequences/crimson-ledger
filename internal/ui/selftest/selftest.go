// Package selftest implements the --selftest flag of the crimson executable: load the shell page in the real
// window, wait until every app is mounted, call shell.state and each app's loadSettings through the real bindings,
// print "SELFTEST OK" and exit 0. It proves the system web view, the shell and every module's bindings work (used by
// the packaging smoke tests). It opens no network connection: the page's CSP forbids it and loadSettings only reads
// the local config.
package selftest

import (
	"encoding/json"
	"fmt"
	"io"
	"slices"
	"strings"
	"time"

	"crimsonledger/internal/ui/window"
)

// DoneBinding is the page-callable function the injected script reports through: selftestDone(mounted, problem).
const DoneBinding = "selftestDone"

// Timeout is how long the page gets to report before the self-test fails.
const Timeout = 20 * time.Second

// pollEvery and maxPolls bound the script's wait for the apps to mount (well inside Timeout).
const (
	pollEvery = 50
	maxPolls  = 300 // 15 s
)

// Wanted reports whether args ask for a self-test run.
func Wanted(args []string) bool {
	return slices.Contains(args, "--selftest")
}

// Inject appends a script (carrying the page's CSP nonce) that, after the page load, waits for window.__shell to
// list every id in apps as mounted, calls shell.state and every "<id>.loadSettings", and reports the outcome
// through DoneBinding.
func Inject(html, nonce string, apps []string) string {
	ids, _ := json.Marshal(apps) // json escapes <, > and &, so an id cannot end the script
	js := `window.addEventListener('load',function(){` +
		`var want=` + string(ids) + `,tries=0;` +
		`function done(m,p){window.` + DoneBinding + `(m,p)}` +
		`function mounted(){var s=window.__shell;return s&&typeof s.mounted==='function'?s.mounted():[]}` +
		`function call(n){var f=window[n];if(typeof f!=='function')return Promise.reject(n);` +
		`try{return Promise.resolve(f()).catch(function(){throw n})}catch(e){return Promise.reject(n)}}` +
		`function probe(m){var names=['shell.state'].concat(want.map(function(id){return id+'.loadSettings'}));` +
		`names.reduce(function(p,n){return p.then(function(){return call(n)})},Promise.resolve())` +
		`.then(function(){done(m,'')},function(n){done(m,String(n)+' did not answer')})}` +
		`(function wait(){var m=mounted();` +
		`if(want.every(function(id){return m.indexOf(id)>=0})){probe(m);return}` +
		`if(++tries>` + fmt.Sprint(maxPolls) + `){done(m,'not every app mounted');return}` +
		`setTimeout(wait,` + fmt.Sprint(pollEvery) + `)})()});`
	script := `<script nonce="` + nonce + `">` + js + `</script>`
	if i := strings.LastIndex(html, "</body>"); i >= 0 {
		return html[:i] + script + html[i:]
	}
	return html + script
}

// Bind registers DoneBinding on w. When the page reports, it prints the verdict to out (SELFTEST OK only when the
// page saw no problem and every id in apps mounted), terminates the window and calls exit with the exit code
// (0 on success, 1 on failure).
func Bind(w window.Window, out io.Writer, exit func(code int), apps []string) error {
	return w.Bind(DoneBinding, func(mounted []string, problem string) (bool, error) {
		var missing []string
		for _, id := range apps {
			if !slices.Contains(mounted, id) {
				missing = append(missing, id)
			}
		}
		if problem == "" && len(missing) > 0 {
			problem = "not mounted: " + strings.Join(missing, ", ")
		}
		code := 0
		if problem == "" {
			_, _ = fmt.Fprintln(out, "SELFTEST OK")
		} else {
			_, _ = fmt.Fprintln(out, "SELFTEST FAILED: "+oneLine(problem))
			code = 1
		}
		w.Terminate()
		exit(code)
		return code == 0, nil
	})
}

// oneLine keeps page text to one short line (it is printed to a terminal or a CI log).
func oneLine(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if len(s) > 200 {
		s = s[:200] + "..."
	}
	return s
}

// Watchdog fails the run if the page never reports (blank window, script blocked).
func Watchdog(out io.Writer, exit func(code int)) {
	time.AfterFunc(Timeout, func() {
		_, _ = fmt.Fprintln(out, "SELFTEST FAILED: the page did not report within", Timeout)
		exit(1)
	})
}
