# internal/config

Finds, loads, validates and atomically saves the JSON config files under `~/.crimson-ledger`
(override with `CRIMSON_LEDGER_HOME`), plus the local HMAC pepper file.

## Key types and functions
- `home.go`: `Home()` (reads the env on every call), `EnsureHome()` (creates the home and `data/` at 0700 and makes them private), `HomeEnv`.
- `file.go`: generic `Load[T Validator](name, def)` and `Save[T](name, v)`. `Load` writes the defaults when the file is missing. Also `readLimited` (1 MiB cap), `decode` (strict) and `writeAtomicWith` (temp file in the same dir, private before any write, fsync, rename).
- `schema.go`: `APIConfig` (api.json), `LoggerConfig` (logger.json), `ViewerConfig` (viewer.json), their `*Defaults()` and `Validate()` methods, `APIConfig.ExpandedDBPath` (`~` expansion), and exported `ValidateServerURL`. `configVersion` is 1.
- `appearance.go`: `Appearance` (the viewer's look), `AppearanceDefaults`, `Resolved()` (fills unset fields, merges shapes), `Validate()`, `Presets()` (the only copy of the built-in palettes), `ColorKeys`/`TrackKeys`, `ValidTimeZone`.
- `pepper.go`: `LoadOrCreatePepper()` for `<home>/api.pepper` (32 random bytes, 0600, created with O_EXCL).
- `perm_unix.go` / `perm_windows.go`: `checkPrivate` and `makePrivate`. Unix uses chmod and rejects group/other bits. Windows replaces the DACL with an owner-only, inheritance-protected one via `x/sys/windows`.

## Boundaries
Imported by `api/cmd/crimson-api`, `database/cmd/crimson-db`, apiclient, ui/settings, logger/internal/app, viewer/internal/app and testkit (for `HomeEnv`). It imports only the stdlib and `golang.org/x/sys/windows` (Windows build). It does not import domain.

## Invariants
- A config file name must be a plain base name (no path separators).
- Load rejects unknown fields, trailing data, symlinks, non-regular files, files over 1 MiB, and on Unix any file readable by group or others.
- Save validates before writing and never leaves a partial file (temp file is removed on failure).
- `server_url` must be https, or http only for 127.0.0.1, ::1 or localhost. It may not carry credentials, a query or a fragment, and it is never echoed in errors.
- `api_key` is empty or matches `clk_[iv]_<8>_<43>`. The key is never echoed in errors.
- A wrong-size pepper file is an error, never silently regenerated, since that would invalidate every API key.
- `Appearance` zero values mean "default". Validate accepts them, and `Resolved()` fills them.

## Gotchas
- Because zero means "unset" in Appearance, an explicit `0` for ints cannot be stored. Bools use `*bool` for this reason.
- `Load` for a missing file writes defaults, so first-run creates the home as a side effect.
- Windows has no group/other bit check in `checkPrivate`. Privacy relies on `makePrivate` ACLs at creation.
- `LoadOrCreatePepper` is local only. The Lambda path reads the pepper from SSM (`internal/awswire`).
- `ViewerConfig.Validate` stops at the first error (`firstError`). `validateCAFile` touches the filesystem.
- `APIConfig.DBPath` defaults to a literal `~/...`; call `ExpandedDBPath`.
- `Presets()` builds a fresh map each call.

## Tests
`schema_test.go` (defaults vs plan, URL/key/CA/field validation, no credential echo), `file_test.go` (round trip, strictness, permissions, symlink, oversize, atomic save), `home_test.go`, `pepper_test.go`, `appearance_test.go` (zero value, resolve, presets, backwards compatibility). Run: `go test ./internal/config/`. Tests use `t.Setenv(HomeEnv, ...)`, so they cannot run in parallel.
