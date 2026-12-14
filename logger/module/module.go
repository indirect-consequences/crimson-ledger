// Package module makes Crimson Scout a shell.Module (docs/plans/merge-apps.md, phase M3). It is the only logger
// package that talks to the shell (internal/archtest); the scout itself stays in logger/internal/app.
package module

import (
	"context"
	_ "embed" // the tile artwork
	"sync"

	"crimsonledger/internal/ui/page"
	"crimsonledger/internal/ui/window"
	"crimsonledger/logger/internal/app"
	"crimsonledger/logger/web"
	"crimsonledger/shell"
)

// ID is Scout's module id (also the shell's default app).
const ID = "scout"

// Tile look: a target (the scout watches the combat log). Accent matches the shell's Scout fake.
const (
	icon   = "M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20zm0 4a6 6 0 1 1 0 12a6 6 0 1 1 0-12zm0 4a2 2 0 1 0 0 4a2 2 0 1 0 0-4z"
	accent = "#c2410c"
)

//go:embed tile.png
var tilePNG []byte

// Module is Scout inside the shell. Its pipeline and its page's status poll run whether or not it is shown.
type Module struct {
	app *app.App

	mu       sync.Mutex
	reg      shell.Registrar
	visible  bool
	autoDone chan struct{} // closed when the launch auto start is over; nil when none was started
}

var _ shell.Module = (*Module)(nil)

// New returns Scout with the production dependencies (logger.json, the real API client and log tailer).
func New() *Module { return newModule(app.RealDeps()) }

func newModule(d app.Deps) *Module { return &Module{app: app.New(d)} }

// ID implements shell.Module.
func (m *Module) ID() string { return ID }

// Meta implements shell.Module.
func (m *Module) Meta() shell.Meta {
	return shell.Meta{Title: "Crimson Scout", Description: "Reads your combat log and uploads it to the server.", Icon: icon, Accent: accent, Image: shell.PNGDataURI(tilePNG)}
}

// Register implements shell.Module: the app's page functions, each named "scout.<name>" by the shell.
func (m *Module) Register(r shell.Registrar) error {
	m.mu.Lock()
	m.reg = r
	m.mu.Unlock()
	return m.app.Register(binder{r: r})
}

// binder lets app.Register (written for a window) bind through the shell's registrar. Only Bind and BindAsync are
// ever called by Register; the embedded nil Window makes any other call panic, which the shell turns into Error.
type binder struct {
	window.Window
	r shell.Registrar
}

func (b binder) Bind(name string, fn any) error      { return b.r.Bind(name, fn) }
func (b binder) BindAsync(name string, fn any) error { return b.r.BindAsync(name, fn) }

// Assets implements shell.Module.
func (m *Module) Assets() page.Assets { return web.Assets() }

// Status implements shell.Module (cheap: counters and a copy of at most 50 activity lines).
func (m *Module) Status() shell.Status {
	st, err := m.app.Status()
	if err != nil {
		return shell.StatusError
	}
	return mapStatus(st)
}

func mapStatus(st app.Status) shell.Status {
	switch st.State {
	case app.StateWatching:
		return shell.StatusOK
	case app.StateUploading, app.StateConnecting:
		return shell.StatusBusy
	case app.StateError:
		return shell.StatusError
	case app.StateIdle:
		if st.NeedsSetup() {
			return shell.StatusWarn
		}
	}
	return shell.StatusIdle
}

// Show implements shell.Module. Cosmetic only.
func (m *Module) Show() { m.setVisible(true) }

// Hide implements shell.Module. Cosmetic only: the pipeline and the page's status poll keep running.
func (m *Module) Hide() { m.setVisible(false) }

func (m *Module) setVisible(v bool) {
	m.mu.Lock()
	m.visible = v
	m.mu.Unlock()
}

// Visible reports whether the shell last showed Scout.
func (m *Module) Visible() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.visible
}

// Start implements shell.Module: when logger.json asks for it, uploading begins in the background (the server check
// can take seconds and must not hold the window back). It returns at once.
func (m *Module) Start(context.Context) error {
	if !m.app.AutoStartWanted() {
		return nil
	}
	done := make(chan struct{})
	m.mu.Lock()
	if m.autoDone != nil {
		m.mu.Unlock()
		return nil
	}
	m.autoDone = done
	r := m.reg
	m.mu.Unlock()
	run := func() {
		defer close(done)
		_, _ = m.app.Start()
	}
	if r != nil {
		r.Go(run) // a panic marks only Scout Error
	} else {
		go run()
	}
	return nil
}

// Stop implements shell.Module: waits (as long as ctx allows) for a pending auto start, then stops the pipeline
// after its last upload. Calling it again is harmless.
func (m *Module) Stop(ctx context.Context) error {
	m.mu.Lock()
	done := m.autoDone
	m.mu.Unlock()
	if done != nil {
		select {
		case <-done:
		case <-ctx.Done():
			_, _ = m.app.Stop()
			return ctx.Err()
		}
	}
	_, err := m.app.Stop()
	return err
}
