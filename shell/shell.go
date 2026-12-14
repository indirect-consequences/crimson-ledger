// Package shell is the merged desktop app's frame (docs/plans/merge-apps.md): one window, an always-visible vertical
// app bar, and the apps as Modules mounted side by side. It never contains app logic and never imports viewer or
// logger; only the wiring in shell/cmd/crimson does.
//
// Wiring order (shell/boot): New -> Page -> (selftest.Inject) -> w.SetHTML -> Start -> w.Run -> Stop.
package shell

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"log"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"crimsonledger/internal/config"
	"crimsonledger/internal/secret"
	"crimsonledger/internal/ui/page"
	"crimsonledger/internal/ui/window"
)

// DefaultApp is selected on first launch and whenever the saved app is missing or unknown.
const DefaultApp = "scout"

// Default window geometry for the merged app (plan section 5).
const (
	Title         = "Crimson"
	DefaultWidth  = 1100
	DefaultHeight = 860
)

// Status is the small state shown as a dot on an app's tile.
type Status string

// The statuses a tile can show. Anything else a module reports is shown as StatusIdle.
const (
	StatusIdle  Status = "idle"  // no dot
	StatusOK    Status = "ok"    // connected / watching
	StatusBusy  Status = "busy"  // uploading, working
	StatusWarn  Status = "warn"  // not set up
	StatusError Status = "error" // failed (also forced after a panic)
)

func (s Status) known() bool {
	switch s {
	case StatusIdle, StatusOK, StatusBusy, StatusWarn, StatusError:
		return true
	}
	return false
}

// Meta describes an app's tile. Icon is SVG path data for a 24x24 viewBox (drawn with DOM APIs, never parsed as
// markup); Accent is "#rrggbb", the fill of the selected tile. Image is optional artwork for the tile as a PNG data
// URI (see PNGDataURI); when set the bar shows it instead of Icon, which stays as the required fallback.
type Meta struct {
	Title, Description, Icon, Accent, Image string
}

// PNGDataURI turns PNG bytes into the data URI Meta.Image expects.
func PNGDataURI(png []byte) string {
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(png)
}

// Module is one app inside the shell. Every call is made through recover(): a panic marks only that module Error.
type Module interface {
	ID() string                 // "scout", "ledger": lowercase letters/digits, at most 16
	Meta() Meta                 // tile title, description, icon, accent
	Register(r Registrar) error // bind page functions (named "<id>.<fn>"); keep r to Push later
	Assets() page.Assets        // Body (shadow-root markup), CSS (scoped to the shadow root), JS (wrapped in a function)
	Status() Status             // cheap; polled once a second
	Show()                      // cosmetic only: the app became visible. Must never start work.
	Hide()                      // cosmetic only: the app is hidden. Must never pause or stop work.
	Start(ctx context.Context) error
	Stop(ctx context.Context) error
}

// Registrar is what a module gets in Register. Bind/BindAsync add the "<id>." prefix; a second binding of the same
// name is an error. Push queues pre-serialised JSON for the module's page (delivered to api.on(channel, fn)); it is
// safe from any goroutine, coalesced (latest wins per channel) and flushed about 10 times a second. Go runs fn in a
// goroutine whose panic marks the module Error instead of killing the process.
type Registrar interface {
	Bind(name string, fn any) error
	BindAsync(name string, fn any) error
	Push(channel string, raw []byte) error
	Go(fn func())
}

// ConfigStore loads and saves shell.json; FileStore is the real one.
type ConfigStore interface {
	Load() (config.ShellConfig, error)
	Save(config.ShellConfig) error
}

type fileStore struct{}

func (fileStore) Load() (config.ShellConfig, error) {
	return config.Load(config.ShellFile, config.ShellDefaults)
}
func (fileStore) Save(c config.ShellConfig) error { return config.Save(config.ShellFile, c) }

// FileStore keeps shell.json under the config home (strict decode, 0600, atomic) via internal/config.
func FileStore() ConfigStore { return fileStore{} }

// Options tunes the shell; zero values take the defaults (see WithDefaults).
type Options struct {
	Store       ConfigStore
	Debounce    time.Duration // delay before the selected app is saved (default 500 ms)
	FlushEvery  time.Duration // outbound push flush period (default 100 ms, about 10 a second)
	StatusEvery time.Duration // status poll period (default 1 s)
	PerFlush    int           // max pushes per flush, served round-robin (default 32)
	Logf        func(format string, args ...any)
}

// WithDefaults fills unset fields.
func (o Options) WithDefaults() Options {
	if o.Store == nil {
		o.Store = FileStore()
	}
	if o.Debounce <= 0 {
		o.Debounce = 500 * time.Millisecond
	}
	if o.FlushEvery <= 0 {
		o.FlushEvery = 100 * time.Millisecond
	}
	if o.StatusEvery <= 0 {
		o.StatusEvery = time.Second
	}
	if o.PerFlush <= 0 {
		o.PerFlush = 32
	}
	if o.Logf == nil {
		o.Logf = log.Printf
	}
	return o
}

// AppInfo is one tile in shell.state().
type AppInfo struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Accent string `json:"accent"`
	Icon   string `json:"icon"`
	Image  string `json:"image,omitempty"`
	Order  int    `json:"order"`
	Status Status `json:"status"`
}

// State is what the page's shell.state() returns.
type State struct {
	Apps     []AppInfo `json:"apps"`
	Selected string    `json:"selected"`
}

// maxImageLen caps Meta.Image (the whole data URI) so a bad module cannot bloat every shell.state() call.
const maxImageLen = 128 << 10

var (
	idPattern      = regexp.MustCompile(`^[a-z][a-z0-9]{0,15}$`)
	bindingPattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,63}$`)
	channelPattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,31}$`)
	accentPattern  = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
	iconPattern    = regexp.MustCompile(`^[MmLlHhVvCcSsQqTtAaZz0-9 ,.\-]+$`)
	imagePattern   = regexp.MustCompile(`^data:image/png;base64,[A-Za-z0-9+/]+={0,2}$`)
)

// Shell owns the window side of the app bar: registry, bindings, outbound queue, status dots and shell.json.
type Shell struct {
	win  window.Window
	opts Options
	mods []*entry
	byID map[string]*entry
	q    *queue

	mu        sync.Mutex
	selected  string
	ready     bool // the page called shell.state, so __shell exists
	sent      map[string]Status
	bound     map[string]bool
	saveTimer *time.Timer
	dirty     bool
	saveMu    sync.Mutex

	cancel context.CancelFunc
	loops  sync.WaitGroup
}

type entry struct {
	sh       *Shell
	m        Module
	id       string
	meta     Meta
	failed   atomic.Bool
	regDone  bool
	bindings []string
}

// New validates the modules (registry order = tile order), restores the selected app and registers every binding.
// A Register error (such as a binding collision) fails New; a panic inside Register only marks that module Error.
func New(w window.Window, opts Options, mods ...Module) (*Shell, error) {
	if len(mods) == 0 {
		return nil, errors.New("shell: no modules")
	}
	s := &Shell{win: w, opts: opts.WithDefaults(), byID: map[string]*entry{}, sent: map[string]Status{}, bound: map[string]bool{}}
	var ids []string
	for i, m := range mods {
		e, err := s.newEntry(i, m)
		if err != nil {
			return nil, err
		}
		s.mods = append(s.mods, e)
		s.byID[e.id] = e
		ids = append(ids, e.id)
	}
	s.q = newQueue(ids)
	s.selected = s.restore()
	if err := s.bindShell(); err != nil {
		return nil, err
	}
	for _, e := range s.mods {
		var regErr error
		e.guard("register", func() { regErr = e.m.Register(registrar{e}) })
		if regErr != nil {
			return nil, fmt.Errorf("shell: %s: register: %w", e.id, regErr)
		}
		e.regDone = true
	}
	return s, nil
}

func (s *Shell) newEntry(i int, m Module) (e *entry, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("shell: module %d panicked while describing itself", i)
		}
	}()
	id, meta := m.ID(), m.Meta()
	switch {
	case !idPattern.MatchString(id):
		return nil, fmt.Errorf("shell: module id %q must be 1-16 lowercase letters or digits", id)
	case id == "shell":
		return nil, errors.New(`shell: module id "shell" is reserved`)
	case s.byID[id] != nil:
		return nil, fmt.Errorf("shell: module id %q registered twice", id)
	case strings.TrimSpace(meta.Title) == "" || len(meta.Title) > 40:
		return nil, fmt.Errorf("shell: %s: title must be 1-40 characters", id)
	case !accentPattern.MatchString(meta.Accent):
		return nil, fmt.Errorf("shell: %s: accent must be #rrggbb", id)
	case len(meta.Icon) > 2000 || !iconPattern.MatchString(meta.Icon):
		return nil, fmt.Errorf("shell: %s: icon must be SVG path data", id)
	case meta.Image != "" && (len(meta.Image) > maxImageLen || !imagePattern.MatchString(meta.Image)):
		return nil, fmt.Errorf("shell: %s: image must be a PNG data URI of at most %d bytes", id, maxImageLen)
	}
	return &entry{sh: s, m: m, id: id, meta: meta}, nil
}

// restore picks the app to show first: the saved one if registered, else Scout, else the first module.
func (s *Shell) restore() string {
	c, err := s.opts.Store.Load()
	if err != nil {
		s.opts.Logf("shell: cannot read %s, starting with the default app: %s", config.ShellFile, secret.Redact(err.Error()))
	} else if s.byID[c.LastApp] != nil {
		return c.LastApp
	}
	if s.byID[DefaultApp] != nil {
		return DefaultApp
	}
	return s.mods[0].id
}

func (s *Shell) bindShell() error {
	if err := s.win.Bind("shell.state", s.State); err != nil {
		return err
	}
	return s.win.Bind("shell.select", func(id string) (bool, error) { return true, s.Select(id) })
}

// State returns the tiles and the selected app. The page calls it once on boot, which also opens the push channel.
func (s *Shell) State() (State, error) {
	st := State{}
	statuses := make([]Status, len(s.mods))
	for i, e := range s.mods {
		statuses[i] = e.status()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, e := range s.mods {
		st.Apps = append(st.Apps, AppInfo{ID: e.id, Title: e.meta.Title, Accent: e.meta.Accent, Icon: e.meta.Icon, Image: e.meta.Image, Order: i, Status: statuses[i]})
		s.sent[e.id] = statuses[i]
	}
	st.Selected = s.selected
	s.ready = true
	return st, nil
}

// Select shows id and hides the previous app (cosmetic calls only) and saves the choice after a short debounce.
func (s *Shell) Select(id string) error {
	next := s.byID[id]
	if next == nil {
		return fmt.Errorf("shell: no app %q", id)
	}
	s.mu.Lock()
	prev := s.byID[s.selected]
	if prev == next {
		s.mu.Unlock()
		return nil
	}
	s.selected = id
	s.dirty = true
	if s.saveTimer == nil {
		s.saveTimer = time.AfterFunc(s.opts.Debounce, s.save)
	} else {
		s.saveTimer.Reset(s.opts.Debounce)
	}
	s.mu.Unlock()
	prev.guard("hide", prev.m.Hide)
	next.guard("show", next.m.Show)
	return nil
}

// save writes the selected app to shell.json (load-modify-save; an unreadable file is replaced by defaults).
func (s *Shell) save() {
	s.saveMu.Lock()
	defer s.saveMu.Unlock()
	s.mu.Lock()
	id, dirty := s.selected, s.dirty
	s.dirty = false
	s.mu.Unlock()
	if !dirty {
		return
	}
	c, err := s.opts.Store.Load()
	if err != nil {
		c = config.ShellDefaults()
	}
	c.LastApp = id
	if err := s.opts.Store.Save(c); err != nil {
		s.opts.Logf("shell: cannot save %s: %s", config.ShellFile, secret.Redact(err.Error()))
	}
}

// Bindings returns the function names (without the prefix) module id registered, sorted.
func (s *Shell) Bindings(id string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	e := s.byID[id]
	if e == nil {
		return nil
	}
	out := append([]string(nil), e.bindings...)
	sort.Strings(out)
	return out
}

// Start starts every module (a failing one is marked Error and reported; the others keep going), shows the selected
// app, and starts the push and status loops. Start errors are returned joined, for logging.
func (s *Shell) Start(ctx context.Context) error {
	ctx, cancel := context.WithCancel(ctx)
	s.cancel = cancel
	var errs []error
	for _, e := range s.mods {
		if !e.regDone {
			continue
		}
		var err error
		if !e.guard("start", func() { err = e.m.Start(ctx) }) {
			errs = append(errs, fmt.Errorf("%s: start panicked", e.id))
		} else if err != nil {
			e.fail("start", secret.Redact(err.Error()))
			errs = append(errs, fmt.Errorf("%s: start: %w", e.id, err))
		}
	}
	s.mu.Lock()
	sel := s.selected
	s.mu.Unlock()
	for _, e := range s.mods {
		if e.id == sel {
			e.guard("show", e.m.Show)
		} else {
			e.guard("hide", e.m.Hide)
		}
	}
	s.loop(ctx, s.opts.FlushEvery, s.flush)
	s.loop(ctx, s.opts.StatusEvery, s.syncStatus)
	return errors.Join(errs...)
}

func (s *Shell) loop(ctx context.Context, every time.Duration, fn func()) {
	s.loops.Add(1)
	go func() {
		defer s.loops.Done()
		t := time.NewTicker(every)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				fn()
			}
		}
	}()
}

// Stop ends the loops, stops every module (in reverse order) and writes a pending shell.json save.
func (s *Shell) Stop(ctx context.Context) error {
	if s.cancel != nil {
		s.cancel()
	}
	s.loops.Wait()
	var errs []error
	for i := len(s.mods) - 1; i >= 0; i-- {
		e := s.mods[i]
		var err error
		if !e.guard("stop", func() { err = e.m.Stop(ctx) }) {
			errs = append(errs, fmt.Errorf("%s: stop panicked", e.id))
		} else if err != nil {
			errs = append(errs, fmt.Errorf("%s: stop: %w", e.id, err))
		}
	}
	s.mu.Lock()
	if s.saveTimer != nil {
		s.saveTimer.Stop()
	}
	s.mu.Unlock()
	s.save()
	return errors.Join(errs...)
}

func (s *Shell) isReady() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.ready
}

// flush sends up to PerFlush coalesced pushes in one Eval (one UI-thread dispatch).
func (s *Shell) flush() {
	if !s.isReady() {
		return
	}
	items := s.q.take(s.opts.PerFlush)
	if len(items) == 0 {
		return
	}
	var b strings.Builder
	for _, it := range items {
		b.WriteString(`window.__shell.push(` + strconv.Quote(it.mod) + `,` + strconv.Quote(it.channel) + `,`)
		b.Write(it.raw)
		b.WriteString(`);`)
	}
	s.win.Eval(b.String())
}

// syncStatus sends the statuses that changed since they were last sent, in one Eval.
func (s *Shell) syncStatus() {
	if !s.isReady() {
		return
	}
	statuses := make([]Status, len(s.mods))
	for i, e := range s.mods {
		statuses[i] = e.status()
	}
	var b strings.Builder
	s.mu.Lock()
	for i, e := range s.mods {
		if s.sent[e.id] != statuses[i] {
			s.sent[e.id] = statuses[i]
			b.WriteString(`window.__shell.setStatus(` + strconv.Quote(e.id) + `,` + strconv.Quote(string(statuses[i])) + `);`)
		}
	}
	s.mu.Unlock()
	if b.Len() > 0 {
		s.win.Eval(b.String())
	}
}

// --- entry: per-module isolation

// guard runs fn and turns a panic into a module failure. It reports whether fn returned normally.
func (e *entry) guard(what string, fn func()) (ok bool) {
	defer func() {
		if r := recover(); r != nil {
			e.fail(what, fmt.Sprint(r))
			ok = false
		}
	}()
	fn()
	return true
}

func (e *entry) fail(what, detail string) {
	e.failed.Store(true)
	e.sh.opts.Logf("shell: app %s failed in %s: %s", e.id, what, secret.Redact(detail))
}

func (e *entry) status() Status {
	if e.failed.Load() {
		return StatusError
	}
	st := StatusIdle
	if !e.guard("status", func() { st = e.m.Status() }) {
		return StatusError
	}
	if !st.known() {
		return StatusIdle
	}
	return st
}
