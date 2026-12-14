# Plan: merge Crimson Ledger and Crimson Scout into one app

Status: phases recorded in sections 9-13 (M6 packaging and docs done; M5 wiring lands alongside it), M7 open. Revised 2026-12-13 (vertical app bar; single executable; both apps always live). Based on the READMEs in the repo (root, BUILD, docs, viewer, logger, internal/ui, config, apiclient, archtest, scripts, tests, docs/plans).

## 1. Goal

One desktop app: **one executable, one window**, one install. The two apps are separated only by a **vertical app bar** app bar** on the left, which is always visible and lists every app as a small square tile, starting from the top. The app opens on **Crimson Scout** by default. Ledger (viewer) and Scout (logger) are modules inside that one program. Both run **fully and continuously** whichever tile is selected, and switching is instant and seamless.

Requested UI:

| Item | Behaviour |
|---|---|
| App bar | Fixed vertical strip on the **left**, always visible, cannot be hidden or disabled. Small square tiles stacked from the top: **Scout first, then Ledger** (registry order; future apps append below). Click a tile to switch app. |
| Default app | **Crimson Scout** on first launch and whenever the saved app is missing or unknown. |
| Executable | A single `crimson` executable (cgo, native webview). No launcher, no `lib/` helper, no `crimson-ledger` / `crimson-scout` binaries. |
| Seamless switch | Both apps are mounted at launch. Selecting a tile only shows one and hides the other: no reload, no re-fetch, no lost scroll, typed text, focus or selection. |
| Always functional | Neither app is paused, throttled or degraded while hidden. Scout uploads and Ledger polls, tracks and updates exactly as if it were selected. |
| Content area | Fills the rest of the window and shows the selected app. |
| Removed | The Apps page with large tiles, the top tab bar with its X button, and the menu bar with the Apps drop-down and "Show tab bar". None of these are built. |
| Persistence | Last selected app survives restart. |

## 2. What exists today (from the READMEs)

- Two separate binaries per app: launcher (`crimson-ledger`, `crimson-scout`, no cgo) that preflights, then execs `lib/<name>-ui` (cgo, webview). Six executables in total (BUILD.md).
- Each UI process owns one window, one embedded page (`viewer/web`, `logger/web`), its own Go bindings (`app.Register`), and its own config file (`viewer.json`, `logger.json`) under `~/.crimson-ledger`.
- Shared plumbing in `internal/ui`: `launcher`, `preflight`, `window`, `page` (CSP page builder, nonce, keyfield), `settings`, `selftest`.
- Ledger = read-only: `data.Poller` (5 s min, backoff, pauses when hidden via `SetVisible(false)`), maps LRU, clipboard, canvas radar. Scout = `pipeline` goroutines (tail, parse, batch, upload) with bounded channels (1024) and a 5 MiB disk queue; page polls `getStatus` every second.
- Both talk only to the API through `internal/apiclient` (viewer holds a view key, scout an ingest key). `archtest` enforces that viewer and logger never import each other's layers and never open sockets.
- Hard page rules: strict CSP (no network, nonce scripts, `data:` images only), no `innerHTML` / `eval` / `fetch` / external URLs, every `$("id")` must exist in the HTML, every Go binding must be used by the page, all scripts of one page share one scope (a duplicate top-level `const` breaks everything), one global `window.__app`.

## 3. Key design decisions

**D1. One executable, one process, one window, one webview; apps are modules.** A new shell owns the window and the app bar. Each app registers a module; the shell never contains app logic. Rejected alternatives: two windows (no shared app bar), iframes (the CSP forbids frames and `frame-ancestors 'none'` is a deliberate security line; loosening it for a UI nicety is not worth it).

**D2. Isolation inside the page: namespaces + Shadow DOM.** Each app mounts into its own shadow root. Its CSS cannot leak, its element ids are local (so `$("id")` lookups and the "every id exists" tests keep working per module), and its script globals live under `window.__apps.<id>` instead of `window.__app`. Scripts are still concatenated by Go, but each module is wrapped in its own function scope, which removes the duplicate-`const` hazard between apps.

**D3. Go side: a module interface, not shared state.**

```go
type Module interface {
    ID() string                        // "ledger", "scout"
    Meta() Meta                        // title, description, icon, accent
    Register(r Registrar) error        // bindings, namespaced "<id>.<fn>"
    Assets() page.Assets               // html body, css, js for the mount
    Status() Status                    // small, cheap, for the tile's status dot
    Show() / Hide()                    // cosmetic only: never pauses work
    Start(ctx) / Stop(ctx) error       // background work lifecycle
}
```

Bindings are registered with an app prefix so the two apps cannot collide (`ledger.search`, `scout.start`). A thin adapter keeps the existing `app.App` types; only the registration names and the web glue change.

**D4. Modules never import each other.** New packages: `app/shell` (window, app-bar state, module registry) and a single `app/cmd/crimson` (the only `main`; cgo, `-tags webview`). `archtest` gains rules: `viewer/...` and `logger/...` must not import each other or `app/shell`; `app/shell` may import module packages only from `app/cmd/*` wiring (not from `shell` itself), so the shell stays testable with fake modules.

**D5. Config: keep the files, add one.** `viewer.json` and `logger.json` stay exactly as they are (no migration, no risk to keys). Add `shell.json` through the same `config.Load/Save` path (strict decode, 0600, atomic, load-modify-save): `last_app` (validated against known ids; unknown or missing falls back to `scout`), `version`. There is no app-bar on/off setting because the bar is always visible. The shared API-key field and Settings forms stay per app (different keys and scopes); the shell adds no secret storage.

**D6. One executable, no launcher.** `crimson` is the whole product: it does the preflight itself (`internal/ui/preflight` runs in-process before the window opens), then opens the shell. `crimson-ledger`, `crimson-scout` and the `lib/` UI binaries are removed from the build and the release; `--selftest` stays on `crimson`. Exit codes (0, 70, 78, 1) unchanged where possible; see the Linux risk in section 7 for 78. The `crimson-api` and `crimson-db` tools are separate server-side programs and are untouched.

## 4. No-slowdown design ("run simultaneously")

The real shared resources are the UI thread (every `Eval` is dispatched to it), the webview's single JS thread, and the API rate limit. Goroutine work (scout pipeline, ledger poller) is already independent and stays that way.

| Risk | Rule |
|---|---|
| UI thread flooded by two apps | A per-module outbound queue in the shell: each module pushes pre-serialised JSON, the shell **coalesces** (latest wins per channel) and flushes at most ~10 times a second, round-robin so neither app starves the other. |
| Hidden app costs | **Nothing is paused.** The Ledger poller keeps sweeping (`SetVisible` is not called on app switch) and Scout keeps its 1 s status poll, so both stay current and correct. Hidden work is kept cheap by design, not disabled: updates to a hidden app are coalesced and applied to its off-screen DOM; only pixel painting is skipped (Ledger canvas draw loop idles while `display:none`, and a full redraw runs in the same frame the tile is selected). Hidden mounts use `display:none` so layout and paint cost is zero. |
| One app crashes | Every module call and binding goes through `recover()`; a panic marks that module `Error`, shows an error dot on its tile and a reload button inside its mount, and never takes the shell or the other module down. |
| One slow API call blocks the other | Separate `apiclient` instances (already per-config), each with its own timeouts and retry; async bindings (`BindAsync`) for anything network-bound; per-module concurrency caps (ledger trails stay at 4). |
| Memory growth | Existing bounds kept (queue 5 MiB, 1024-slot channels, 8-entry map LRU, 50 activity lines). Map images are decoded on first use (not at shell start), as today. |
| Start-up cost | Both modules start and mount at launch (needed for seamless switching and for Ledger to be current). Scout is shown first. To keep launch fast, Ledger's mount is built after the first paint of Scout (next idle frame), so the default app appears without waiting for Ledger. Scout auto-start (`AutoStartUpload`) runs at launch regardless of selection. |
| Budgets | Add to T21: app switch under 50 ms with no visible flash; shell adds under 2 MB resident; Scout throughput and Ledger sweep latency unchanged within 5 % versus today's separate apps (benchmark both before and after). |

## 5. UI specification

Layout: a two-column window. Left column is the app bar (fixed width, full height, never collapses or hides). Right column is the content area holding one shadow-root mount per app; only the selected app is displayed.

App bar
- `role="tablist"` with `aria-orientation="vertical"`; each tile is a `button role="tab"` with `aria-selected`. Roving tabindex: Up/Down arrows move between tiles, Home/End jump to first/last, Enter/Space selects.
- Tiles are small squares (about 44 px, 8 px gap, 8 px padding), stacked from the top in registry order: **Scout**, then **Ledger**. Cards come from the module registry, so a future app only adds a tile.
- Each tile shows an inline SVG icon built with DOM APIs (no `innerHTML`, no external files). The name appears as a tooltip (`title` plus `aria-label`) since tiles have no text.
- Selected tile: filled with the app accent colour and a 3 px marker on the bar's inner edge. Hover lifts slightly; focus ring is visible.
- A small status dot on the tile corner: Scout uploading / error, Ledger connected / not set up. Updated from `Module.Status()` at most once a second and only when changed.
- No close buttons, no X, no menu: nothing in the bar can hide it or stop an app.
- Light/dark follows `prefers-color-scheme` and the existing appearance setting.

Startup and switching
- First launch (or unknown saved id): Scout selected. Otherwise the last selected app, saved to `shell.json` on change (debounced).
- Clicking a tile shows that app and hides the other. This is a pure show/hide of already-live DOM: no teardown, no reload, no re-fetch, and each app keeps its scroll position, form input, focus target and (Ledger) tracked players and map. Neither app is stopped or paused.

Shortcuts: Ctrl+1 / Ctrl+2 jump to the app at that position, Ctrl+Tab / Ctrl+Shift+Tab cycle. Every action is also reachable by clicking a tile.

Window: default 1100x860 (Ledger's 1100x760 and Scout's 720x860 merged; the app bar adds about 60 px of width; Scout's form is centred in its mount). Minimum height keeps all tiles visible.

## 6. Phases

Each phase is one commit, tests first, `make check` green, strict CSP kept, no new external requests.

| Phase | Work | Tests / acceptance |
|---|---|---|
| M0 Baseline | Benchmark Ledger sweep and Scout pipeline throughput as separate apps; record in the plan. Fix the known `archtest` CI path bug (`../../../.circleci` should be `../../.circleci`) so the CI guard tests stop skipping. | Baseline numbers stored; CI tests now run, not skip. |
| M1 Shell skeleton | `app/shell`: module interface, registry, namespaced registrar, coalescing outbound queue, panic recovery, `shell.json` via `config`. Fake modules only. | Go unit tests with `FakeWindow`: registration collisions rejected, coalescing, recovery, config round trip and strict validation. New archtest rules. |
| M2 Shell page | `shell/web`: left vertical app bar with square tiles, default-to-Scout selection, keyboard support, mount/show/hide API (Shadow DOM, per-module scope wrapper). | `node --test` with `domfake.mjs` for every control (same style as `ui.test.mjs`): default selection is Scout, bar cannot be hidden, arrows/Home/End/Ctrl+digit work; `web_test` rules extended: no `innerHTML`/`eval`/URLs, every id and binding used. |
| M3 Port Scout | Wrap `logger/internal/app` as a module; web glue moves from `window.*` globals to `mount(root, api)`; bindings renamed `scout.*`. Auto-start moved to module `Start`; the 1 s status poll is unchanged. | Existing logger tests pass unchanged except renames; new test: pipeline and status poll keep running with Scout hidden. |
| M4 Port Ledger | Same for `viewer/internal/app`; `Show/Hide` are cosmetic only (no `SetVisible(false)`); canvas draws only while shown, with an immediate full redraw on show; map images decode on first use. | Existing viewer + JS suites pass; new tests: sweeps and data updates continue while hidden, and the first frame after show is already current (no stale data, no wait for the next poll). |
| M5 Integration | single `app/cmd/crimson` wires both modules; in-process preflight; `--selftest` covers shell + both modules (`SELFTEST OK`); old launcher and `*-ui` mains deleted; settings per app unchanged. | Runs both apps together against a `make it-local`-style local API: Scout uploads while Ledger is selected and Ledger keeps updating while Scout is selected; uploaded data appears in Ledger; benchmark within 5 % of M0. |
| M6 Packaging and docs | `build-all.sh`, `build-linux.sh`, `build-macos.sh`, `build-windows.ps1`, `package.sh`, `package-test.sh`, `windows-smoke.ps1`, Dockerfile.build, CircleCI jobs (one `crimson` binary replaces launchers and `lib/` UIs), `INSTALL.md` (user-facing, no repo paths), README, BUILD.md, docs/README, PLAN.md status, per-package READMEs. Bump `VERSION` to 1.3.0 per the release flow. | `package-test.sh` updated; `doc-test.sh` still matches the INSTALL table rows; macOS/Windows selftests green in CI. |
| M7 Real-window check | Run on Linux and Windows (the open WebView PoCs from T12/T14 still apply): screenshots of the app bar with Scout selected (default) and Ledger selected, both apps, light and dark. | Screenshots attached; any layout bugs fixed. |

## 7. Risks and open questions

- **Never seen in a real window.** The viewer UI is still unverified in WebKitGTK/WebView2/WKWebView (docs/plans/viewer-parity-and-appearance.md). Shadow DOM and canvas inside it need an early real-window spike in M2, before M3/M4.
- **Shadow DOM and the global `keyfield`/appearance code.** The shared key field and `style.js` assume document-level lookups; they must take a root argument. Budget time for this in M2-M4.
- **One shared UI thread** remains the hard limit; the coalescing queue is the mitigation, measured in M5.
- **Release naming.** Archives are currently `crimson-ledger-<v>-<plat>` (viewer + scout). Keep the archive name so download scripts keep working, but it now contains the single `crimson` executable; the old launcher names disappear (documented in release notes and `INSTALL.md`).
- **Linux missing libraries (exit 78).** Today the no-cgo launcher can print a friendly "install webkit2gtk" message because the cgo UI is a separate file. A single cgo executable that links WebKitGTK is rejected by the dynamic loader before `main` runs, so the friendly message is impossible on Linux when the library is missing. Windows (WebView2 is runtime-detected) and macOS (WKWebView is a system framework) are unaffected. Recommended: accept this, keep the library table in `INSTALL.md`, and make `doc-test.sh` assert the loader error plus a working `--selftest` after install. Alternative if a friendly message is required: load WebKitGTK with `dlopen` at runtime, which costs extra cgo work and a fork of the webview binding.
- **Always-live hidden apps** mean two apps share the API rate limit and one UI thread at all times; this is covered by the coalescing queue and measured in M5.
- **Scope choice.** The merged app could also share one connection form (server address once, two keys). Not planned: scopes differ (ingest vs view) and keeping files separate is the safe option.

Decisions taken from your instructions: single executable (no aliases), both apps always live, Scout default.

Question for you:
1. Linux only: accept that a missing WebKitGTK shows the system loader error instead of our friendly message (recommended), or invest in `dlopen` loading to keep the friendly message?

## 8. Claude config (done, user settings)

`~/.claude/settings.json` now has:
- `permissions.additionalDirectories`: `C:\Users\corts\Documents\Workspace`. Reads inside it are normal; reads anywhere else outside the session's folders still ask first.
- `permissions.ask`: prompts before shell commands that dump or read environment variables (`env`, `printenv`, `set`, `export`, `echo $...`, `Get-ChildItem Env:`, `$env:...`, `[Environment]::...`, `/proc/*/environ`).
These are `ask`, not `deny`, as requested ("without first asking"). Limits: pattern rules cannot catch every spelling of an environment read, and a Bash command can read files outside the folder in ways Claude Code can only prompt for, not prevent. For a hard guarantee, add the sandbox (`sandbox.filesystem.denyRead`) or switch the rules to `deny`.

## 9. M0 baseline (recorded)

Tools: Go go1.27.1 windows/amd64; gcc not installed (so no `-race`); Node v22.23.4 installed.

Fix applied: `internal/archtest/ci_test.go` now reads `../../.circleci/config.yml`. `TestCI_MacOSOnlyOnTags` and `TestCI_ReleaseIsProtected` now run and PASS (no longer SKIP).

Benchmarks (`go test -run xxx -bench . -benchtime 1s`, i9-12900K, 24 threads). Both were missing and were added as `*_bench_test.go` next to the code:
- `viewer/internal/data`: `BenchmarkPollerSweep` (one poll cycle with a fake client, publish and wait; no network): 483.8 ns/op.
- `logger/internal/pipeline`: `BenchmarkParseBatch` (one line through the parse and batch stages, alternating map and hit lines; flush at input close): 1133 ns/op.

| Package | Status | Benchmark ns/op |
|---|---|---|
| viewer/internal/app | FAIL | - |
| viewer/internal/clip | ok | - |
| viewer/internal/data | ok | PollerSweep 483.8 |
| viewer/internal/maps | ok | - |
| viewer/web | ok | - |
| logger/internal/app | FAIL | - |
| logger/internal/pipeline | ok | ParseBatch 1133 |
| logger/web | ok | - |
| internal/apiclient | ok | - |
| internal/apiserver | ok | - |
| internal/archtest | ok (CI tests now run) | - |
| internal/awswire | ok | - |
| internal/config | ok | - |
| internal/domain | ok | - |
| internal/logparse (6 subpackages) | ok | - |
| internal/secret | ok | - |
| internal/store/dynamostore | ok | - |
| internal/store/sqlitestore | FAIL | - |
| internal/testkit | FAIL | - |
| internal/testkit/faultapi | ok | - |
| internal/ui/launcher | FAIL | - |
| internal/ui/page | ok | - |
| internal/ui/preflight | ok | - |
| internal/ui/selftest | ok | - |
| internal/ui/settings | FAIL | - |
| internal/ui/window | ok | - |

Node (`node --test viewer/web/*.test.mjs internal/ui/page/*.test.mjs`): 112 pass, 0 fail, 0 skipped.

Failures seen at baseline (not fixed in M0):
- `viewer/internal/app` `TestAppearanceFixtureMatchesGo`: `viewer/web/testdata/appearance.json` is stale (fix: `UPDATE_FIXTURES=1 go test ./viewer/internal/app`).
- `logger/internal/app` `TestDiscoverLogsDir`: the `linux` case expects a path and gets "" on this Windows host.
- `internal/store/sqlitestore` `TestStore_AfterMaxPing_DatabaseIsConsistent`: temp dir cleanup fails, `ledger.db` still in use by another process (Windows file locking).
- `internal/testkit` `TestTempHome_SetsEnvToPrivateDir`: mode `-rwxrwxrwx`, want `0700` (Windows permissions).
- `internal/ui/launcher` `TestResolve_RefusesOutsideDir`: expected refusal, not returned.
- `internal/ui/settings` `TestSaveSettings_StoreFailure`: expected error, none returned.

Packages with no test files: viewer, viewer/cmd/*, viewer/maps, logger, logger/cmd/*, internal/ui, internal/logparse, internal/store, internal/store/storetest.

## 10. M1/M2 done

Built test-first (pseudocode in the test file headers, tests red, code, green, then a smoke run). Packages live under `shell/` (not `app/`). This replaces the `app/shell` and `app/cmd/crimson` names in D4: the wiring main will be `shell/cmd/crimson`.

What exists:
- `crimsonledger/shell`: `Module`, `Meta{Title,Description,Icon,Accent}`, `Status` (`idle|ok|busy|warn|error`), `Registrar`, `New(w window.Window, Options, mods...)` (registry order = tile order; the wiring passes Scout then Ledger), `(*Shell).Page() (html, nonce, err)`, `State()`, `Select(id)`, `Start(ctx)`, `Stop(ctx)`, `Bindings(id)`, `BuildPage([]ModuleAssets)`, `FileStore()` (shell.json), consts `DefaultApp="scout"`, `DefaultWidth/Height=1100x860`. Wiring order: `New -> Page -> selftest.Inject -> SetHTML -> Start -> Run -> Stop`.
- `internal/config`: `ShellConfig{version,last_app}`, `ShellDefaults()` (scout), `ShellFile`. Unknown or unreadable `last_app` falls back to scout (then the first module).
- `internal/ui/page.ScriptTag(js, nonce)`: extra nonced script element (used for one script per module).
- `shell/web`: `index.html` (bar + content), `shell.css`, `shell.js`, `domfake.mjs`, `shell.test.mjs` (38 tests), `smoke.mjs`, `testdata/page.html` (built by Go from the fakes; refresh with `go test ./shell -run TestPageFixture -update`).
- `shell/shelltest`: `Fake` modules (`Scout()`, `Ledger()`, `New(id,title,accent)`, scripted panics), `FakeAssets/ThrowingAssets/BrokenAssets`, `CheckAssets(t, assets, bindings)`, `Banned`.
- `internal/archtest`: viewer/logger must not import `crimsonledger/shell`; non-cmd `shell/...` must not import viewer or logger; only `shell/cmd/crimson` may import both apps; shipping code must not import `shell/shelltest`.

Contract for the ports (M3/M4):
- Go: implement `shell.Module`. In `Register(r)`, bind with plain names (`r.Bind("getStatus", fn)`, `r.BindAsync("start", fn)`); the page sees `window["scout.getStatus"]`. A repeated name is an error. Push with `r.Push(channel, json.Marshal output)` (latest wins per channel, flushed at most about 10 times a second, round-robin between modules). Run background goroutines with `r.Go(fn)` so a panic marks only that module Error. `Show/Hide` are cosmetic only. `Status()` must be cheap (polled every second; changes are pushed as `__shell.setStatus(id, s)`).
- Web: `Assets()` returns `page.Assets{Body, CSS, JS}`. Body is markup for the shadow root (no script, style or template). CSS is scoped to the shadow root. JS is the body of `function (root, api) { "use strict"; ... }`; top-level `const` is local to the module. Use `api.$("id")` (not `document`), `api.call("name", ...args)` (returns a Promise and rejects on a missing binding or a Go error), `api.on(channel, fn)` (a value pushed before the handler exists is kept, latest only), `api.onShow(fn)`, `api.onHide(fn)`, `api.shown()`, and `api.ns` (= `window.__apps.<id>`) for globals. Check the module's assets with `shelltest.CheckAssets`.
- Not done yet: a reload button for a failed module (it shows an error text and an error dot), and following Ledger's appearance setting in the bar (the bar follows `prefers-color-scheme` only). Binding names containing a dot (`scout.start`) need the M7 real-window check on WebView2/WebKitGTK.

## 11. Port notes

Keyfield (M3, usable by the Ledger port now; old callers unchanged):
- `window.__app.keyfield.mount(host, o, env)`: `host` is an Element **or an id string**. An id is looked up with `env.$` (pass the shell's `api.$`), else `env.root.getElementById`, else `document.getElementById`; a missing id throws `keyfield: no element #<id>`. Elements are created with `env.doc`, else `host.ownerDocument` (a ShadowRoot has no `createElement`), else `document`. `o` and the return value (`{input, remask, newKey}`) are unchanged. Inside a module: `window.__app.keyfield.mount("key-field", {hasKey, mask, reveal}, { $: api.$ })`.
- CSS: `page.Build` puts `keyfield.css` in the document head, which a shadow root does not see. A module appends `page.KeyfieldCSS()` (Go) to its own `Assets().CSS`.
- The keyfield script itself is still added once per document by `page.Build` (the shell page includes it), so `window.__app.keyfield` exists before any module script runs.

Scout (M3, done; built test-first, pseudocode at the top of `logger/module/module_test.go` and `logger/web/scout.test.mjs`):
- `crimsonledger/logger/module`: `module.New() *module.Module` (production deps, `logger.json`), `module.ID = "scout"`. Wiring: `shell.New(w, opts, module.New(), <ledger>)`. `Register` reuses `app.Register` through a small adapter, so the page sees `scout.getStatus`, `scout.start`, ... (nine bindings). `Start(ctx)` auto starts in the background (through `r.Go`) only when `auto_start_upload` and a key are set, and returns at once. `Stop(ctx)` waits for a pending auto start (bounded by ctx), then `app.Stop`; repeated calls are fine. `Show/Hide` only record visibility (`Visible()`). Status: watching -> ok; uploading/connecting -> busy; error -> error; idle after a start refused for settings (`app.Status.NeedsSetup()`) -> warn; else idle.
- `logger/web`: `Assets()` is the module page (`:host` CSS, `max-width:720px` centred, key field CSS appended; JS uses only `api.*` plus `window.__app.keyfield`). The status poll is a `setTimeout` chain (one at a time, 1 s after the last ended) and never stops while hidden. `Standalone()` wraps the same script for the old `crimson-scout-ui` window (document-level api over unprefixed bindings) until M5 deletes it.
- archtest: `adapters` map in `internal/archtest/arch_test.go`: under an app only the listed adapter package may depend on `crimsonledger/shell` (a package importing the adapter counts too).
- Tests: `go test ./logger/module` (identity/order, prefixed bindings, `shelltest.CheckAssets`, auto start, Stop idempotent and bounded, status table, pipeline + `scout.getStatus` + tile status keep going while hidden, a binding panic leaves the shell and Ledger alive, page fixture, `node --test` in `logger/web`, and a node smoke of the real Shell + real Scout page). Refresh the fixture with `go test ./logger/module -run TestPageFixture -update`.
- Shared test seam: `shell/web/domfake.mjs` windows now have `addEventListener/removeEventListener` (the key field listens for window blur). `shell/web/testdata/page.html` was regenerated because it embeds `keyfield.js`.

Ledger (M4, done; built test-first, pseudocode at the top of `viewer/internal/app/module_test.go`, `viewer/module/module_test.go`, `viewer/module/smoke_test.go` and `viewer/web/module.test.mjs`):
- `crimsonledger/viewer/module`: `module.New() (*module.Ledger, error)` (bundled maps, OS clipboard, `viewer.json`), `module.ID = "ledger"`, `module.Accent`. Wiring: `l, err := module.New()` then `shell.New(w, opts, scout, l)`. `NewWithDeps(app.Deps)` is for tests. `Register` calls `app.RegisterModule(r, push, r.Go)`: 17 bindings as `ledger.<fn>` (no `setVisible`, no `testConnection`), poller updates as `r.Push("update", json)`, poll loop under `r.Go`. `Start(ctx)` = `app.SetBase(ctx)` + `app.Connect()` (polling starts here). `Show/Hide` only record `Shown()`; the poller is never paused. `Stop(ctx)` cancels and waits for the loop; repeated calls are fine. Status: not configured / retrying -> warn, ok -> ok, key rejected / client failed -> error, connecting -> idle.
- `viewer/internal/app`: `Connect` keeps a running loop when server, key, CA file and interval are unchanged (wakes it unless it is ok), so the page's boot `connect` after Go's `Start` does not restart polling. `Deps.Sleep` is the poller's sleep seam. `Charts` never returns null. `Register(w)` (stand-alone window) is unchanged.
- `viewer/web`: body wrapped in `<div id="app" class="app">` (theme `data-theme`, `compact`, `reduce` and the ui-scale font size are set there, never on the shell's `<html>/<body>`); CSS uses `:host` and `.app`, `rem` became `em`. Libraries keep their files and each runs in its own scope with `window.__app = api.ns`; `app.js` is the module body (`api.$`, `api.call`, `api.on("update")`, `root.querySelectorAll`). The radar loop paints only while shown and `onShow` resizes, loads a due map image and paints in the same call; map images are never fetched while hidden. Window keys (Escape, H) act only while shown and never with Ctrl/Meta/Alt; the real target is `composedPath()[0]`. `LegacyAssets()` wraps the same script for the old `crimson-ledger-ui` until M5.
- archtest: `adapters["crimsonledger/viewer"] = viewer/module`; `crimsonledger/shell` left the viewer row of `rules` (the adapter rule covers it).
- Tests: `go test ./viewer/...` (app module seam, identity/order, prefixed bindings, `shelltest.CheckAssets`, Start polls, Stop idempotent, sweeps and pushes continue while hidden, status table, panic isolation, and a node smoke of the real Shell + real Ledger page with a real pushed update); `node --test` in `viewer/web` (112, incl. the ported ui/radar/panels/look suites in shadow-root form). `viewer/web/domfake.mjs` now mounts into an open shadow root and has `bootShell` for whole shell pages.

## 12. M5 integration

Built test-first: pseudocode at the top of `shell/boot/boot_test.go` (flags, exit codes, startup order, self-test), `shell/boot/selftest_node_test.go`, `internal/ui/selftest/selftest_test.go` and `shell/cmd/crimson/integration_test.go`; every new test was run red, then the code, then green, then smoke runs.

What exists:
- `shell/cmd/crimson/main.go` (the only desktop `main`): `os.Exit(boot.Run(os.Args[1:], boot.Production(version, modules)))`, `modules()` = Scout, then Ledger. `var version = "dev"`, stamped with `-ldflags "-X main.version=<v>"`. Builds with `-tags webview` for the real window (cgo on Linux/macOS; on Windows go-webview2 is pure Go, so `CGO_ENABLED=0 go build -tags webview` works); without the tag it compiles and exits 70.
- `shell/boot` (no viewer/logger imports): `ParseFlags`, `Run(args, Deps) int`, `Production(version, modules)`, `Deps` (stdout/stderr, preflight Check/Family/Dialog, Modules, NewWindow, Store, Exit, Watchdog, Logf, StopTimeout, Shell options).
- `internal/ui/selftest`: `Inject(html, nonce, apps)` and `Bind(w, out, exit, apps)` replace the one-app versions. `shell/web/shell.js` gained `__shell.mounted()` (ids mounted without failing, tile order).
- `viewer/module.NewWithSleep(sleep)`: production Ledger with the poller's wait replaced (whole-app tests only).

```
flags (Go flag syntax, -x == --x):
  --selftest | --version | --app=<id> | -h/--help ; -psn_* ignored (macOS Finder) ; anything else -> usage, exit 2
exit codes: 0 ok | 1 start failed or SELFTEST FAILED | 2 bad command line | 70 built without -tags webview | 78 missing libs
Run:
  parse -> help/version (no preflight, no window)
  preflight.Check("Crimson") in-process; missing -> preflight.Report(stderr) + Dialog -> 78   (the launcher's text)
  mods = Modules() (Scout, Ledger); error -> 1
  --app must be a module id (else 2, before any window); it only changes what shell.json's Load returns this run
  w = NewWindow{"Crimson", 1100x860, Debug false}; ErrBuiltWithoutWebview -> 70; other error -> 1
  s = shell.New(w, opts, mods...) -> html = s.Page()
  selftest: html = selftest.Inject(html, nonce, ids); selftest.Bind(w, stdout, record, ids); Watchdog(stdout, os.Exit)
  w.SetHTML(html)
  not selftest: s.Start(ctx) (an app's start error is logged, never fatal)
  w.Run()
  s.Stop(ctx with StopTimeout 10 s); w.Destroy()
  selftest: no report -> "SELFTEST FAILED: the window closed before the page reported", 1; else the verdict (0/1)
page self-test script:
  on load: poll __shell.mounted() every 50 ms (<= 15 s) until it lists every app ("not every app mounted" otherwise)
  then shell.state, scout.loadSettings, ledger.loadSettings in turn -> selftestDone(mounted, "" | "<name> did not answer")
  Go prints SELFTEST OK only if problem == "" and every app is in mounted
```

Decisions: a self-test does not call `Start` (no uploads from a check run, as the old scout UI skipped `AutoStart`); the binding no longer calls `os.Exit` itself but terminates the window, so `Stop` still runs and `Run` returns the code (the 20 s watchdog still exits directly). Exit code 2 is new (bad command line). On Linux the 78 path stays reachable only for a non-cgo build (section 7).

Removed: `viewer/cmd/crimson-ledger`, `viewer/cmd/crimson-ledger-ui`, `logger/cmd/crimson-scout`, `logger/cmd/crimson-scout-ui`, `internal/ui/launcher` (nothing else used it), `logger/web.Standalone`, `viewer/web.LegacyAssets` (+ their tests), viewer `App.Register(w)` / `SetVisible` / `Close` and `data.Poller.SetVisible` (the poller can no longer be paused at all), logger `App.AutoStart` (the module uses `AutoStartWanted` + `Start`). Viewer app tests now register through `RegisterModule`.

archtest: `TestOneDesktopExecutable` (only `shell/cmd/crimson` among `main` packages may depend on `internal/ui/window`; it must use window, shell and both adapters; `internal/ui/launcher` must not exist); the testkit check also covers `shell/boot` and `shell/cmd/crimson`.

Integration (`go test ./shell/cmd/crimson`, about 4 s): `boot.Run` with the production deps except a scripted FakeWindow, a passing preflight and a 20 ms Ledger poll wait; the real `apiserver` over SQLite behind `httptest` (loopback), ingest + view keys, real `logger.json`/`viewer.json` in a temp home. Script: Ledger selected -> Scout tails a temp combat log and uploads player A -> Ledger pushes an update naming A; two more lines -> uploads keep rising while Scout is hidden; Scout selected -> Ledger keeps sweeping (+10 while hidden) and its push names player B uploaded meanwhile; `scout.getStatus` answers; no API error; no request after `Stop`. Typical run: 4 pings, ~200 sweeps. Stable over `-count=3`.

Smoke (this Windows host): `go build ./... && go vet ./...` (also `GOOS=linux`, `GOOS=darwin`) OK. `go run ./shell/cmd/crimson --version` -> `crimson dev`; without the tag `--selftest` -> `crimson: this build has no window support (compile with -tags webview)`, exit 70; `--app=radar` -> exit 2. A real `-tags webview -H=windowsgui` build with a scratch `CRIMSON_LEDGER_HOME`: `--selftest` -> `SELFTEST OK`, exit 0 (WebView2); `--version` -> `crimson 1.3.0-m5`.

Tests: `go test ./...` green except the four known Windows-only failures from section 9 (sqlitestore temp-file lock, testkit 0700 mode, ui/settings store failure, logger/internal/app linux path); `internal/ui/launcher` is gone and `viewer/internal/app` now passes. `node --test` over shell, logger, viewer and page suites: 180 pass.

Performance vs M0 (`go test -run xxx -bench . -benchtime 1s -count 5`, median):

| Benchmark | M0 ns/op | M5 ns/op | Change |
|---|---|---|---|
| `viewer/internal/data` `BenchmarkPollerSweep` | 483.8 | 443.6 | -8.3 % |
| `logger/internal/pipeline` `BenchmarkParseBatch` | 1133 | 1135 | +0.2 % |

Both within the 5 % budget (the poller is slightly faster without the visibility check).

For M6: release binary `crimson` (`crimson.exe` on Windows) built from `./shell/cmd/crimson` with `-tags webview -ldflags "-X main.version=<v>"` (plus `-H=windowsgui` on Windows); `--selftest` prints `SELFTEST OK` on stdout. `scripts/check.sh`'s socket grep already covers `shell` and skips `_test.go` (the integration test uses `httptest`).

## 13. M6 done

Status: done 2026-12-13 (packaging, CI, docs; not tagged). Built test-first: the pseudocode below, then `package-test.sh` changed and run red (`FAIL: archive holds an old launcher or lib/ UI`), then `package.sh` until green.

Files changed:
- `scripts/package-test.sh`: fake dist now has `crimson`, `crimson-api`, `crimson-db` plus planted stale `crimson-ledger`, `crimson-scout`, `lib/*-ui`; asserts no `lib/`/launcher in any archive and that each desktop archive (tar and zip) holds exactly `crimson[.exe]`, `LICENSE`, `INSTALL.md`; api archive unchanged.
- `scripts/package.sh`: desktop archive `crimson-ledger-<v>-<plat>` packs only `crimson`; no `lib/` handling.
- `scripts/build-all.sh`, `scripts/build-linux.sh`, `scripts/build-macos.sh`, `scripts/build-windows.ps1`: build `./shell/cmd/crimson` (`-tags webview`; cgo on Linux/macOS, `CGO_ENABLED=0 -H=windowsgui` on Windows) instead of two launchers and two `lib/*-ui`; macOS otool check now on `crimson`.
- `scripts/windows-smoke.ps1`: `crimson.exe --selftest` once; fails if an old launcher or `lib` is present; ACL check unchanged.
- `scripts/check.sh`: listening-socket guard also covers `shell`; messages name the desktop app.
- `scripts/doc-test.sh`: asserts the system loader error (`error while loading shared libraries`, naming a WebKitGTK/GTK library) before the install and `crimson --selftest` = `SELFTEST OK` after; install command fed `yes` (the doc commands are interactive).
- `.circleci/config.yml`: macOS selftest is `crimson --selftest | grep -qx 'SELFTEST OK'`; step names and header comment. Workflow, filters, context unchanged.
- `Dockerfile.build` (comment), `Makefile` (compile checks include `./shell/...`), `VERSION` 1.2.0 -> 1.3.0. `Dockerfile.api` not affected.
- `docs/INSTALL.md` (one app, app bar, Scout default, upgrade note, Linux loader-error section, `--selftest`, settings files incl. `shell.json`; table rows and `sudo` commands unchanged), `README.md`, `BUILD.md` (binary table, CI table, assets, gotchas incl. the gone exit 78), `docs/README.md`, `scripts/README.md`, `docs/PLAN.md` (status update, launcher sections marked as 1.2 and older), this file.
- Not changed: `tests/README.md` (mentions no desktop binary); `docs/tasks/*` (historical briefs, flagged in `docs/README.md`); READMEs under `viewer/`, `logger/`, `internal/` (owned by M5).

Checks run: `package-test.sh` OK (in a Debian container: the Windows host has no `zip`, and the checkout has CRLF endings, so the files are copied and CR-stripped first); `bash -n` on every changed script; shellcheck 0.10.0 (Docker) reports only pre-existing lines (SC2094 build-all, SC2155 check, SC2016 doc-test); PowerShell parser 0 errors on both `.ps1`; `go test ./internal/archtest/...` ok, incl. `TestCI_*` (yaml.v3 parse of the CI config); doc-test's INSTALL.md row extraction still yields the apt/dnf/pacman commands. Not run here: the real builds (no gcc, no Mac), `doc-test.sh` (needs `dist/linux-amd64/crimson`), `windows-smoke.ps1`.

Contract for M5 / open:
- `shell/cmd/crimson` must declare `var version = "dev"` (the builds pass `-X main.version=<VERSION>`; Go ignores `-X` for an undeclared variable). Not present when M6 was written (`shell/cmd/crimson` did not exist yet).
- `windows-smoke.ps1` relies on a `-H=windowsgui` process writing `SELFTEST OK` to the stdout handle that `Start-Process -RedirectStandardOutput` passes it; if M5's `--selftest` prints nowhere in GUI mode, the first CI run will show it.
- Release notes for v1.3.0 should say the launchers are gone (INSTALL.md has the upgrade note).

Pseudocode (written before the tests):

```
VERSION = 1.3.0; LD = "-s -w -X main.version=$VERSION"   (shell/cmd/crimson declares `var version = "dev"`)

build (per platform, into dist/<plat>/, no lib/ dir any more):
  linux-<native arch>:  crimson      CGO_ENABLED=1 -tags webview ./shell/cmd/crimson   (needs webkit2gtk-4.1, 4.0 pc shim)
                        crimson-api  crimson-db   CGO_ENABLED=0
  windows-amd64:        crimson.exe  CGO_ENABLED=0 -tags webview -ldflags "-H=windowsgui $LD" (WebView2 binding is pure Go)
                        crimson-api.exe crimson-db.exe
  macos-universal:      crimson (cgo, arm64+amd64 lipo, ad-hoc codesign, links only /System/Library and /usr/lib)
                        crimson-api crimson-db
  lambda/{public,admin}.zip unchanged

package <v> dist out:
  for plat in linux-amd64 linux-arm64 macos-universal windows-amd64 (skip missing dirs):
    crimson-ledger-<v>-<plat>/{crimson[.exe], LICENSE, INSTALL.md}      name kept so download scripts keep working
    crimson-api-<v>-<plat>/{crimson-api[.exe], crimson-db[.exe], LICENSE, INSTALL.md}   unchanged
  only named files are copied: stale crimson-ledger, crimson-scout or lib/*-ui left in dist never ship
  crimson-ledger-lambda-<v>.zip, SHA256SUMS (+ .sig) unchanged

package-test asserts:
  every archive name above exists, checksums verify, no junk (.git .env *.db poc)
  ledger archive (tar and zip) holds exactly crimson[.exe], LICENSE, INSTALL.md; no lib/, no launcher names, no api
  api archive still holds crimson-api and crimson-db
smokes:
  windows-smoke: crimson.exe --selftest -> SELFTEST OK, config JSON ACLs owner-only
  macOS CI: dist/macos-universal/crimson --selftest
  doc-test (Linux): before install, running crimson fails with the loader error naming libwebkit2gtk/libgtk
                    (exit != 0, "error while loading shared libraries"); after the INSTALL.md command,
                    xvfb-run crimson --selftest prints SELFTEST OK
```

## 14. M7 real-window check (partial)

- Windows (WebView2): `go build -tags webview ./shell/cmd/crimson` builds and `crimson.exe --selftest` prints `SELFTEST OK` (exit 0); `--version` prints `crimson 1.3.0`. This proves the shell boots and both apps mount in a real WebView2 window, and that dotted binding names (`scout.*`, `ledger.*`) work there.
- NOT done: screenshots of the app bar with Scout and Ledger selected (light and dark), and any run on Linux (WebKitGTK) or macOS (WKWebView). A screen capture was declined by the permission system, so visual layout is still unchecked by eye. Do this by hand: run `crimson`, click both tiles, toggle OS light/dark.
- Linux without WebKitGTK shows the system loader error (accepted, documented in INSTALL.md).
- Remaining known failures on Windows, all pre-existing (confirmed with changes stashed for api/deploy): api/deploy `TestTemplate_CustomDomainIsOptional`, sqlitestore file lock, testkit 0700 mode, ui/settings, logger/internal/app linux-path case.
- Not built yet: reload button for a failed module; app bar following Ledger's appearance setting.
