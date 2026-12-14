# viewer

The Crimson Ledger viewer: one of the two apps inside the `crimson` desktop executable (`shell/cmd/crimson`, registered after Scout). It shows live player contacts on a radar canvas, with search, tracked-player trails, a kill-bounty list, status/history panels and an appearance editor. It is read-only against the Crimson Ledger HTTP API; no data is persisted except `viewer.json` (a test enforces this). `doc.go` is a stub.

## Layout

```
module/                   the shell adapter: module.New() / NewWithSleep (tests), id "ledger", bindings "ledger.<fn>"
internal/app/             page-callable bindings (app.go, appearance.go)
internal/data/            Poller: sweep loop with backoff (poller.go)
internal/maps/            Store: zone image -> data: URI with LRU (maps.go)
internal/clip/            OS clipboard via external tool (clip.go)
maps/                     embedded zone images + index.json (package vmaps, doc.go)
web/                      frontend assets + web.go (embeds them) + JS tests
```

## Architecture and data flow

1. User runs `crimson`; `shell/boot` preflights in-process, builds the modules (`module.New()`: `maps.Open(vmaps.FS)`, `app.New(app.RealDeps(store, clip.Copy))`), opens the window (1100x860) and the shell, which calls `RegisterModule` and later `Start` (`SetBase` + `Connect`; polling begins) and `Stop`.
2. The page is mounted in a shadow root of the shell page (`web.Assets()`); `--selftest` checks it through `ledger.loadSettings`.
3. Page boot (`web/app.js start()`): `getView` + `getAppearance`; if not `configured` opens settings; else `connect()` then `getCharts()`.
4. `App.Connect` (`app.go`) stops any old poller, loads `viewer.json`, builds a client (`apiclient.New`), starts `data.Poller` in a goroutine.
5. Each sweep result is serialised by `App.publish` (JSON via `encoding/json`) and pushed through the shell (`r.Push("update", json)`, coalesced). The page replaces `st.contacts`, redraws, refreshes trails.
6. On-demand calls (search, trail, bounty, charts, testViewer) are `BindAsync`; quick local ones (`connect`, `setRuleset`, `getMap`, `copyTarget`, `getView/saveView`, appearance get/save/reset) are sync `Bind`.

### Bound functions (`App.RegisterModule`, app.go; the shell prefixes them `ledger.`)
Sync: `connect`, `setRuleset`, `getMap`, `copyTarget`, `getView`, `saveView`, `getAppearance`, `saveAppearance`, `resetAppearance` plus settings `loadSettings`, `saveSettings`, `revealKey`. Async: `getCharts`, `search`, `getTrail`, `getBounty`, `testViewer`. (`setVisible` and `testConnection` were stand-alone-window only and are gone since M5.)

### Key types
- `app.Deps` (Backend, LoadConfig, SaveConfig, NewClient, Maps, Clipboard): test seams; `RealDeps` is production wiring. `app.Client` = `data.Sweeper` + Check/Players/Trail/Bounty/Charts.
- `app.Result{OK,Code,Message,RequestID}` embedded in `ChartsResult`, `SearchResult`, `TrailResult`, `BountyResult`; `failure(err)` maps `apiclient.APIError` to code/requestId and redacts via `secret.Redact`. Errors are returned as data (nil Go error) so the page can show them; Go errors are reserved for config load failures.
- `app.ViewPrefs` (ruleset, orientation, selectedMap, showHistory, configured).
- `app.AppearanceView` / `AppearanceSave` (appearance.go): resolved look, defaults, presets (`config.Presets()`, the only copy), colour/track key order, time zone.
- `data.Poller` (`poller.go`): states `connecting/ok/error/authFailed`; `Options{Client,Params,Interval,Publish,Sleep,Jitter}`.
- `maps.Store` (`maps.go`): `Open(fs)`, `DataURI(zone)`, `Normalize`, `Has`.

### Polling rules (`data/poller.go`)
Minimum interval 5 s (clamped), backoff doubles per consecutive failure up to 120 s, +-10 % jitter, nothing pauses it (Ledger stays current while its tile is hidden), `Wake()` forces an immediate sweep (ruleset change, settings saved). A `NotModified` (304) sweep publishes nothing unless the state just changed to ok. `authFailed` stops the loop for good; the user must save settings and `connect` again. Sweeps ask for `MaxAgeSec` 900 and the effective ruleset (`""`/`"auto"` -> `normal`).

### Maps (`internal/maps`, `maps/`)
`maps/index.json` has `zones` keyed by normalised name (lowercase `[a-z0-9]`) with `name,file,w,h,revealed`. The directory holds `index.json`, `doc.go` and 77 `*.webp` images (Azeroth, Kalimdor-style zone names such as `Alterac.webp`, `Barrens.webp`, ...). index.json still lists `.png` filenames; `Store.file` prefers the `.webp` sibling and falls back to the listed file. File names must equal `path.Base` (blocks traversal). Encoded images are cached in an 8-entry LRU. `doc.go` embeds `*` as `vmaps.FS`. Images are produced by `scripts/maps-to-webp.sh`. Chart rectangles (map id -> bounds) come from the API, not from the bundle.

### Clipboard (`internal/clip`)
Runs `pbcopy` / `clip.exe` / `wl-copy` / `xclip` / `xsel` with the text on stdin (3 s timeout). `ErrUnavailable` makes `CopyTarget` return code `no_clipboard` with the text so the page can show it for Ctrl+C.

## Frontend (`web/`)

Embedded by `web.go`; `Assets()` concatenates scripts in this order: `style.js, tracks.js, radar.js, list.js, panels.js, world.js, appearance.js, app.js` (modules first; `app.js` wires). Everything shares `window.__app` (`.style`, `.tracks`, `.radar`, `.list`, `.panels`, `.world`, `.keyfield`, `.onUpdate`). `index.html` is the body, `app.css` the stylesheet.

| File | Role (pure unless noted) |
|---|---|
| `style.js` | palette resolution from Go presets, shapes per reaction, `pipStyle`, `drawPip`, FNV-1a `trackIndex`, WCAG `contrast` |
| `tracks.js` | tracked-player set (capped), trail `segments` split on time gaps, `withLive`, `worldPath`, `limiter` (max 4 trail fetches) |
| `radar.js` | `project`, `clampView`, `draw` (canvas), `hitTest/hitTarget`, labels, grid, trails |
| `list.js` | grouping, `autoMap`, `mapOptions`, `tipLines`, `applyFilters`, time formatting |
| `panels.js` | `statusModel`, `historyModel` (view models, no DOM) |
| `world.js` | world-map zone anchor table and per-zone pies/paths |
| `appearance.js` | table-driven Appearance tab with live preview (DOM) |
| `app.js` | state `st`, rendering, event wiring, calls into Go bindings (DOM) |

Orientation `std`/`alt` swaps axes; the world view is never rotated. Tests: `domfake.mjs` is a minimal DOM used by `ui.test.mjs`, `look.test.mjs`, `panels.test.mjs`, `radar.test.mjs`; `testdata/appearance.json` is a fixture shared with `app/fixture_test.go`.

## Invariants

- No string built from API data is concatenated into JS; only `json.Marshal` output is passed to `Eval` (`TestApp_Publish_EscapesApiTextInsideScript`).
- Page code must not use `innerHTML`, `eval(`, `fetch(`, `new Function`, `http(s)://`, `src=`/`href=`, `target=_blank` (enforced by `web_test.go`). The SVG namespace string is split in JS to dodge the URL check.
- Every `$("id")` in `app.js` must exist in `index.html`; every Go binding must be called on the page and vice versa (`web_test.go`).
- Colour presets exist only in Go (`config.Presets`); no preset hex values in JS.
- Clipboard text is only `/target <Name>` where Name matches `^[\p{L}][\p{L} '\-]{0,23}$`; trail GUIDs must match `^(Player|Creature|Pet|Vehicle)-\d+-[0-9A-F]{4,16}$` before any request. Search needs >= 2 runes.
- Per-call timeout 15 s; limits: search 50, trail 2000, bounty 100.
- Settings and view prefs always do load-modify-save of viewer.json so unrelated fields (key, server) survive.

## Gotchas

- `App.win` is set in `Register`; `publish` silently drops updates before that.
- `SetRuleset` updates in-memory cfg and file, then `Wake()`s the poller; `Connect` re-reads config, so changing server/key requires `connect` again.
- `Trail` mapID 0 means all maps; the History panel shows only the newest page (`truncated`).
- Joined scripts share one scope per `<script>` element: a duplicate top-level `const` breaks everything (`TestAssets_PageScriptParses` guards via `node --check`).
- `TestJSSuites` and the parse test skip when `node` is absent.

## Tests

`go test ./viewer/...` (Go + `node --test` for `web/` and `internal/ui/page`). Go: `app_test.go` (register completeness, error redaction, escaping, clipboard, no persisted data beyond viewer.json), `poller_test.go` (backoff, jitter, auth stop, hidden/visible), `maps_test.go` (LRU, traversal, every indexed zone has an image), `clip_test.go`, `web_test.go`, `appearance_test.go`/`fixture_test.go`.
