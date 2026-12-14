// Package shelltest holds fake modules and asset checks for tests of the shell and of the real modules.
// It must only be imported from _test.go files (internal/archtest enforces this for shipping packages).
package shelltest

import (
	"context"
	"errors"
	"sync"

	"crimsonledger/internal/ui/page"
	"crimsonledger/shell"
)

// Fake is a module with scripted behaviour. Panic names the methods (and bindings) that panic:
// "ID", "Meta", "Register", "Assets", "Status", "Show", "Hide", "Start", "Stop", or "bind:<name>".
type Fake struct {
	IDValue   string
	MetaValue shell.Meta
	AssetsVal page.Assets
	// Bindings registered by Register; Async ones through BindAsync. Defaults: ping (sync), slow (async), boom (panics).
	Bindings      map[string]any
	AsyncBindings map[string]any
	StartErr      error
	Panic         map[string]bool

	mu     sync.Mutex
	status shell.Status
	calls  []string
	reg    shell.Registrar
}

// Default accents and icons for the fakes (the real modules bring their own).
const (
	ScoutAccent  = "#c2410c"
	LedgerAccent = "#b91c1c"
	iconPath     = "M4 4h16v16H4z"
)

// New returns a fake module with id, a title derived from it and the standard fake page (see FakeAssets).
func New(id, title, accent string) *Fake {
	f := &Fake{
		IDValue:   id,
		MetaValue: shell.Meta{Title: title, Description: "fake " + id, Icon: iconPath, Accent: accent},
		AssetsVal: FakeAssets(),
		Panic:     map[string]bool{},
		status:    shell.StatusOK,
	}
	f.Bindings = map[string]any{
		"ping": func(s string) (string, error) { return "pong:" + id + ":" + s, nil },
		"boom": func() (bool, error) { panic("boom in " + id) },
	}
	f.AsyncBindings = map[string]any{"slow": func(n int) (int, error) { return n * 2, nil }}
	return f
}

// Scout and Ledger are the two fakes in registry order.
func Scout() *Fake  { return New("scout", "Crimson Scout", ScoutAccent) }
func Ledger() *Fake { return New("ledger", "Crimson Ledger", LedgerAccent) }

func (f *Fake) hit(name string) {
	f.mu.Lock()
	f.calls = append(f.calls, name)
	p := f.Panic[name]
	f.mu.Unlock()
	if p {
		panic(name + " panicked in " + f.IDValue)
	}
}

// Calls returns the lifecycle calls seen so far ("Start", "Show", "Hide", "Stop", ...).
func (f *Fake) Calls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

// Count returns how often name was called.
func (f *Fake) Count(name string) int {
	n := 0
	for _, c := range f.Calls() {
		if c == name {
			n++
		}
	}
	return n
}

// SetStatus changes what Status reports.
func (f *Fake) SetStatus(s shell.Status) { f.mu.Lock(); f.status = s; f.mu.Unlock() }

// Registrar returns what Register received (nil before).
func (f *Fake) Registrar() shell.Registrar { f.mu.Lock(); defer f.mu.Unlock(); return f.reg }

// ID implements shell.Module.
func (f *Fake) ID() string {
	if f.Panic["ID"] {
		panic("ID")
	}
	return f.IDValue
}

// Meta implements shell.Module.
func (f *Fake) Meta() shell.Meta {
	if f.Panic["Meta"] {
		panic("Meta")
	}
	return f.MetaValue
}

// Register implements shell.Module: binds every fake binding, panicking ones wrapped.
func (f *Fake) Register(r shell.Registrar) error {
	f.hit("Register")
	f.mu.Lock()
	f.reg = r
	f.mu.Unlock()
	for name, fn := range f.Bindings {
		if err := r.Bind(name, fn); err != nil {
			return err
		}
	}
	for name, fn := range f.AsyncBindings {
		if err := r.BindAsync(name, fn); err != nil {
			return err
		}
	}
	return nil
}

// Assets implements shell.Module.
func (f *Fake) Assets() page.Assets { f.hit("Assets"); return f.AssetsVal }

// Status implements shell.Module.
func (f *Fake) Status() shell.Status {
	f.mu.Lock()
	p, s := f.Panic["Status"], f.status
	f.mu.Unlock()
	if p {
		panic("Status")
	}
	return s
}

// Show implements shell.Module.
func (f *Fake) Show() { f.hit("Show") }

// Hide implements shell.Module.
func (f *Fake) Hide() { f.hit("Hide") }

// Start implements shell.Module.
func (f *Fake) Start(context.Context) error { f.hit("Start"); return f.StartErr }

// Stop implements shell.Module.
func (f *Fake) Stop(context.Context) error { f.hit("Stop"); return nil }

// ErrFake is a ready-made error for StartErr.
var ErrFake = errors.New("fake failure")
