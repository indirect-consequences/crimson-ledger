// Package boot is the whole crimson executable except its wiring (docs/plans/merge-apps.md D6, M5): command line,
// in-process preflight, window, shell, self-test and shutdown, with every outside effect injected through Deps so
// it is tested with fake windows and modules. shell/cmd/crimson only supplies the modules (Scout, then Ledger).
// It never imports viewer or logger (internal/archtest).
package boot

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"crimsonledger/internal/config"
	"crimsonledger/internal/secret"
	"crimsonledger/internal/ui/preflight"
	"crimsonledger/internal/ui/selftest"
	"crimsonledger/internal/ui/window"
	"crimsonledger/shell"
)

// AppName is the product name in the preflight message and dialog.
const AppName = "Crimson"

// Exit codes: the old launcher's (0, 1, 70, 78) plus 2 for a bad command line.
const (
	ExitOK                  = 0
	ExitStartFailed         = 1
	ExitUsage               = 2
	ExitBuiltWithoutWebview = 70
	ExitMissingLibs         = 78
)

const usage = `usage: crimson [--app=scout|ledger] [--selftest] [--version]

  --app=ID     open this app first (this run only; the app bar remembers your own choice)
  --selftest   open the window, check that every app loads, print SELFTEST OK and exit
  --version    print the version and exit

exit codes: 0 ok, 1 start failed, 2 bad command line, 70 built without window support,
78 missing system libraries`

// Flags is the parsed command line.
type Flags struct {
	SelfTest, Version, Help bool
	App                     string
}

var appIDPattern = regexp.MustCompile(`^[a-z][a-z0-9]{0,15}$`)

// ParseFlags reads the command line (Go flag syntax: -x and --x are the same). macOS Finder's -psn_* is ignored.
func ParseFlags(args []string) (Flags, error) {
	var f Flags
	fs := flag.NewFlagSet("crimson", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.BoolVar(&f.SelfTest, "selftest", false, "")
	fs.BoolVar(&f.Version, "version", false, "")
	fs.BoolVar(&f.Help, "help", false, "")
	fs.BoolVar(&f.Help, "h", false, "")
	app := fs.String("app", "\x00", "")
	var kept []string
	for _, a := range args {
		if !strings.HasPrefix(a, "-psn_") {
			kept = append(kept, a)
		}
	}
	if err := fs.Parse(kept); err != nil {
		return Flags{}, err
	}
	if fs.NArg() > 0 {
		return Flags{}, fmt.Errorf("unexpected argument %q", fs.Arg(0))
	}
	if *app != "\x00" {
		if !appIDPattern.MatchString(*app) {
			return Flags{}, errors.New("--app needs an app id such as scout or ledger")
		}
		f.App = *app
	}
	return f, nil
}

// Deps is everything Run touches outside its arguments.
type Deps struct {
	Version        string
	Stdout, Stderr io.Writer
	Check          func(app string) []preflight.Missing    // preflight.Check
	Family         func() string                           // preflight.Family
	Dialog         func(app string, m []preflight.Missing) // preflight.Dialog
	Modules        func() ([]shell.Module, error)          // registry order = tile order (Scout, Ledger)
	NewWindow      func(window.Options) (window.Window, error)
	Store          shell.ConfigStore // nil: shell.FileStore() (shell.json)
	Exit           func(code int)    // the self-test watchdog ends a hung run through it
	Watchdog       func(out io.Writer, exit func(code int))
	Logf           func(format string, args ...any)
	StopTimeout    time.Duration // bound on stopping the apps after the window closed
	Shell          shell.Options // tuning (tests); Store and Logf are filled from the fields above
}

// Production returns the real dependencies; modules builds the apps once the preflight passed.
func Production(version string, modules func() ([]shell.Module, error)) Deps {
	return Deps{
		Version: version, Stdout: os.Stdout, Stderr: os.Stderr,
		Check: preflight.Check, Family: preflight.Family, Dialog: preflight.Dialog,
		Modules: modules, NewWindow: window.New,
		Exit: os.Exit, Watchdog: selftest.Watchdog, Logf: log.Printf,
		StopTimeout: 10 * time.Second,
	}
}

// Run is the crimson executable; it returns the process exit code.
func Run(args []string, d Deps) int {
	f, err := ParseFlags(args)
	if err != nil {
		_, _ = fmt.Fprintf(d.Stderr, "crimson: %v\n%s\n", err, usage)
		return ExitUsage
	}
	switch {
	case f.Help:
		_, _ = fmt.Fprintln(d.Stdout, usage)
		return ExitOK
	case f.Version:
		_, _ = fmt.Fprintf(d.Stdout, "crimson %s\n", d.Version)
		return ExitOK
	}
	if missing := d.Check(AppName); len(missing) > 0 {
		preflight.Report(d.Stderr, AppName, missing, d.Family())
		d.Dialog(AppName, missing)
		return ExitMissingLibs
	}
	mods, err := d.Modules()
	if err != nil {
		return fail(d, err)
	}
	ids, err := moduleIDs(mods)
	if err != nil {
		return fail(d, err)
	}
	store := d.Store
	if store == nil {
		store = shell.FileStore()
	}
	if f.App != "" {
		if !slices.Contains(ids, f.App) {
			_, _ = fmt.Fprintf(d.Stderr, "crimson: no app %q (apps: %s)\n", f.App, strings.Join(ids, ", "))
			return ExitUsage
		}
		store = firstApp{ConfigStore: store, id: f.App}
	}
	w, err := d.NewWindow(window.Options{Title: shell.Title, Width: shell.DefaultWidth, Height: shell.DefaultHeight})
	if errors.Is(err, window.ErrBuiltWithoutWebview) {
		_, _ = fmt.Fprintf(d.Stderr, "crimson: %v\n", err)
		return ExitBuiltWithoutWebview
	}
	if err != nil {
		return fail(d, err)
	}
	defer w.Destroy()
	return runWindow(d, f, w, store, mods, ids)
}

func runWindow(d Deps, f Flags, w window.Window, store shell.ConfigStore, mods []shell.Module, ids []string) int {
	opts := d.Shell
	opts.Store, opts.Logf = store, d.Logf
	s, err := shell.New(w, opts, mods...)
	if err != nil {
		return fail(d, err)
	}
	html, nonce, err := s.Page()
	if err != nil {
		return fail(d, err)
	}
	var verdict atomic.Int32 // the self-test's exit code + 1 once the page reported; 0 = no report
	if f.SelfTest {
		html = selftest.Inject(html, nonce, ids)
		if err := selftest.Bind(w, d.Stdout, func(code int) { verdict.Store(int32(code) + 1) }, ids); err != nil {
			return fail(d, err)
		}
		d.Watchdog(d.Stdout, d.Exit)
	}
	if err := w.SetHTML(html); err != nil {
		return fail(d, err)
	}
	if !f.SelfTest { // a check run must not upload anything; the page's own calls are enough to prove the apps work
		if err := s.Start(context.Background()); err != nil {
			d.Logf("crimson: an app did not start (the others keep running): %s", secret.Redact(err.Error()))
		}
	}
	w.Run()
	ctx, cancel := context.WithTimeout(context.Background(), d.StopTimeout)
	defer cancel()
	if err := s.Stop(ctx); err != nil {
		d.Logf("crimson: stopping: %s", secret.Redact(err.Error()))
	}
	if f.SelfTest {
		v := verdict.Load()
		if v == 0 {
			_, _ = fmt.Fprintln(d.Stdout, "SELFTEST FAILED: the window closed before the page reported")
			return ExitStartFailed
		}
		return int(v - 1)
	}
	return ExitOK
}

func fail(d Deps, err error) int {
	_, _ = fmt.Fprintf(d.Stderr, "crimson: %s\n", secret.Redact(err.Error()))
	return ExitStartFailed
}

func moduleIDs(mods []shell.Module) (ids []string, err error) {
	defer func() {
		if recover() != nil {
			err = errors.New("an app failed while describing itself")
		}
	}()
	for _, m := range mods {
		ids = append(ids, m.ID())
	}
	return ids, nil
}

// firstApp makes the shell open on id for this run (--app) without writing it: shell.json changes only when the
// user switches apps, like without the flag.
type firstApp struct {
	shell.ConfigStore
	id string
}

func (f firstApp) Load() (config.ShellConfig, error) {
	c, err := f.ConfigStore.Load()
	if err != nil {
		c = config.ShellDefaults()
	}
	c.LastApp = f.id
	return c, nil
}
