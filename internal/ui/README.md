# internal/ui

Shared desktop-window plumbing for the one desktop executable `crimson` (`shell/cmd/crimson`, wired in `shell/boot`), which hosts both apps (Ledger, the viewer in `viewer/`, and Scout, the logger in `logger/`, which uses `settings.LoggerBackend`). `doc.go` is only a package stub. Each subpackage is small and independent.

## Layout

| Package | File(s) | Purpose |
|---|---|---|
| `preflight` | `preflight.go`, `linux.go`, `darwin.go`, `windows.go` | Detects a missing web-view engine before the window opens; `shell/boot` runs it in-process (`Check("Crimson")`, then `Report` + `Dialog`, exit 78). Pure Go. Linux: `purego.Dlopen` of `libwebkit2gtk-4.1.so.0` (alt 4.0.so.37) and `libgtk-3.so.0`. macOS: `sw_vers` >= 11. Windows: WebView2 `pv` registry value. `Report` prints per-distro install hints (matching family first). |
| `window` | `window.go`, `async.go`, `webview_unix.go`, `webview_windows.go`, `stub.go`, `fake.go` | `Window` interface over the native web view. Real impls are behind build tag `webview` (webview_go on unix, go-webview2 on Windows). `stub.go` (`!webview`) makes `New` return `ErrBuiltWithoutWebview`. `FakeWindow` is the test double. |
| `page` | `page.go`, `keyfield.js/.css`, `keyfield.test.mjs` | `Build(Assets{HTML,CSS,JS,Body})` returns one inline HTML document plus a fresh per-call nonce. Always prepends the shared masked API-key field. |
| `settings` | `settings.go`, `backends.go` | Go side of the settings form: `Bindings` (`LoadSettings`, `SaveSettings`, `RevealKey`, `TestConnection`) over a `Backend` interface (`ViewerBackend` -> viewer.json, `LoggerBackend` -> logger.json). |
| `selftest` | `selftest.go` | `--selftest` support for the shell page: `Wanted`, `Inject(html, nonce, apps)` (nonced script: on load waits for `window.__shell.mounted()` to list every app, then calls `shell.state` and each `<id>.loadSettings`, then `selftestDone(mounted, problem)`), `Bind(w, out, exit, apps)` (prints `SELFTEST OK` only when every app mounted and nothing failed, else `SELFTEST FAILED: <reason>`; terminates the window), `Watchdog` (20 s). Used by packaging smoke tests. |

## Data flow

```
crimson (shell/boot.Run): flags -> preflight.Check -> modules -> window.New -> shell.New (Register, "<id>.<fn>") -> Page (page.Build) -> w.SetHTML -> Start -> w.Run -> Stop
page JS  --window.fn(args)-->  Go (JSON-decoded args)  --> promise result
Go --Eval("window.__shell.push(id, channel, <json>)")--> page   (shell queue: coalesced, only pre-serialised JSON)
```

## Key mechanisms

- **Async bindings** (`window/async.go`, `bindAsync`): `BindAsync(name, fn)` registers a native stub `__go_<name>(id, ...args)` that only decodes args and spawns a goroutine; the goroutine later `Eval`s `window.__goDone(id, ok, json)`. An init-script shim (`asyncShim`) defines `window[name]` as a promise-returning wrapper. Used for anything that waits on the network so the UI thread never blocks. Calls may overlap, so fns must be concurrency-safe. `fn` must be non-variadic with at most 2 results.
- **Real `Eval` is dispatched** to the UI thread (`w.Dispatch`), so it is safe from any goroutine.
- **CSP page** (`page.Build`): `default-src 'none'; script-src/style-src 'nonce-...'; img-src data:; connect-src 'none'; base-uri/form-action 'none'; frame-ancestors 'none'`. No network, no external URLs; maps arrive as `data:` URIs. `inert()` escapes `</script`/`</style` (case-insensitive) inside embedded assets.
- **API key handling** (`settings`): `View` never contains the key, only `HasKey` and `secret.Mask()`. `SaveSettings` keeps the stored key when `APIKey` is nil or equals the mask. `RevealKey` is the only function returning the key and logs the event (not the value). Errors pass through `secret.Redact`; `fieldOf` maps an error message to a known field name for the form. Backends keep fields the form does not edit by load-modify-save.
- **keyfield.js**: `mount(host, {hasKey, mask, reveal}, env)`; the real key enters the DOM only after `reveal()` resolves, and re-masks after 15 s (`REMASK_MS`). Remounting replaces the old field. `newKey()` returns null when untouched.

## Invariants

- Exit codes of `crimson` (`shell/boot`): 0 ok, 1 start failed, 2 bad command line, 70 built without webview, 78 missing libs.
- `SetHTML` never navigates to a URL. Debug (devtools) must be false in release.
- A new nonce per `Build`; `selftest.Inject` must reuse that nonce.
- `FakeWindow.Bind` rejects funcs with zero results (mirrors real libs); async real binds allow 0 to 2.

## Gotchas

- `linux.go` deliberately never `dlclose`s the probed libraries; unloading GTK/WebKit segfaults under `-race`.
- `Dialog` is a no-op on Linux (message goes to stderr); on Windows it shells to PowerShell; on macOS it uses `osascript`.
- Without `-tags webview` `crimson` compiles but `window.New` fails at runtime (exit 70). On Windows the tag needs no cgo (go-webview2 is pure Go); on Linux and macOS it does.
- `ViewerBackend.File()` is a display string (`~/.crimson-ledger/viewer.json`), not the resolved path.
- `FakeWindow.Terminate/Run` fields are not mutex-guarded (only `Eval` is).

## Tests

`go test ./internal/ui/...`. Notable: `page_test` (exact CSP, nonce everywhere, no external URLs), `settings_test` (never returns key, placeholder keeps key, redaction), `async_test`, `preflight_test` (exact report text, distro/registry/mac tables), `selftest_test` (verdict rules; the injected script itself runs in node against a real shell page in `shell/boot`). JS: `node --test` in `page/` (`keyfield.test.mjs`), also run via `viewer/web`'s `TestJSSuites`.
