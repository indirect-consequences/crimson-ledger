// Package module makes Crimson Ledger (the viewer) a shell.Module for the merged app (docs/plans/merge-apps.md M4).
// It only adapts viewer/internal/app: bindings go through the shell's prefixed registrar ("ledger.<fn>"), live
// updates through r.Push("update", json), and the poll loop starts in Start and keeps running while the app is hidden.
package module

import (
	"context"
	_ "embed" // the tile artwork
	"sync/atomic"
	"time"

	"crimsonledger/internal/ui/page"
	"crimsonledger/shell"
	"crimsonledger/viewer/internal/app"
	"crimsonledger/viewer/internal/clip"
	"crimsonledger/viewer/internal/maps"
	bundle "crimsonledger/viewer/maps"
	"crimsonledger/viewer/web"
)

// ID is the module id (tile, binding prefix, shell.json last_app).
const ID = "ledger"

// Accent is the selected tile's colour (the viewer's crimson).
const Accent = "#b91c1c"

// icon is a radar: outer ring, inner ring and a sweep line (SVG path data for a 24x24 viewBox).
const icon = "M12 3a9 9 0 1 0 9 9M12 7a5 5 0 1 0 5 5M12 12l6-6"

//go:embed tile.png
var tilePNG []byte

// Ledger is the viewer inside the shell.
type Ledger struct {
	a     *app.App
	shown atomic.Bool
}

// New is the production module: bundled map images and the OS clipboard, viewer.json under the config home.
func New() (*Ledger, error) { return NewWithSleep(nil) }

// NewWithSleep is New with the poller's wait between sweeps replaced (nil: a real timer). Only whole-app tests
// (shell/cmd/crimson) pass one, so they see many sweeps against a local API without waiting the 5 s minimum.
func NewWithSleep(sleep func(ctx context.Context, d time.Duration) error) (*Ledger, error) {
	store, err := maps.Open(bundle.FS)
	if err != nil {
		return nil, err
	}
	d := app.RealDeps(store, clip.Copy)
	d.Sleep = sleep
	return NewWithDeps(d), nil
}

// NewWithDeps builds the module around app with the given seams (tests).
func NewWithDeps(d app.Deps) *Ledger { return &Ledger{a: app.New(d)} }

// ID implements shell.Module.
func (l *Ledger) ID() string { return ID }

// Meta implements shell.Module.
func (l *Ledger) Meta() shell.Meta {
	return shell.Meta{Title: "Crimson Ledger", Description: "Live radar of what your scouts uploaded", Icon: icon, Accent: Accent, Image: shell.PNGDataURI(tilePNG)}
}

// Register implements shell.Module: every page function as "ledger.<fn>", updates as pushes on channel "update"
// (latest wins), and the poll loop under the shell's panic guard.
func (l *Ledger) Register(r shell.Registrar) error {
	push := func(raw []byte) { _ = r.Push("update", raw) }
	return l.a.RegisterModule(r, push, r.Go)
}

// Assets implements shell.Module: the page for the shadow root, with the shared key field's CSS (a shadow root does
// not see the document's).
func (l *Ledger) Assets() page.Assets {
	a := web.Assets()
	a.CSS = page.KeyfieldCSS() + "\n" + a.CSS
	return a
}

// Status implements shell.Module (cheap: no I/O).
func (l *Ledger) Status() shell.Status {
	switch l.a.Health() {
	case app.HealthNotConfigured, app.HealthRetrying:
		return shell.StatusWarn
	case app.HealthOK:
		return shell.StatusOK
	case app.HealthRejected, app.HealthFailed:
		return shell.StatusError
	}
	return shell.StatusIdle
}

// Show implements shell.Module. Cosmetic only: the page repaints itself on api.onShow.
func (l *Ledger) Show() { l.shown.Store(true) }

// Hide implements shell.Module. Cosmetic only: polling and updates go on (no SetVisible(false)).
func (l *Ledger) Hide() { l.shown.Store(false) }

// Shown reports whether the shell shows Ledger now.
func (l *Ledger) Shown() bool { return l.shown.Load() }

// Start implements shell.Module: polling starts here and ends with ctx or Stop. Without saved settings there is
// nothing to poll yet (status warn); the page opens its settings and connects after they are saved.
func (l *Ledger) Start(ctx context.Context) error {
	l.a.SetBase(ctx)
	_, err := l.a.Connect() // a failure is reported to the page by connect and shown by Status, not fatal here
	return err
}

// Stop implements shell.Module: ends polling and waits for the loop. Safe to call more than once.
func (l *Ledger) Stop(ctx context.Context) error { return l.a.Stop(ctx) }
