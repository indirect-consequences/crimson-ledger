# internal/domain

Pure types of the Crimson Ledger API contract plus the single validation gate for untrusted pings.
No I/O; standard library only (`doc.go`). It is the bottom layer of the dependency graph.

## Key types and functions
- `types.go`: `Ping` (POST /v1/pings body), `Contact`, `Fix`, `Chart`, `Kill`, and response rows `SweepContact`, `KillTotal`. Enums `Reaction`, `Ruleset`, `FixKind`, each with a `Valid()` method. JSON tags are the wire contract.
- `decode.go`: `DecodePing(r, maxBytes)` reads at most `maxBytes+1`, then strict-decodes (`DisallowUnknownFields`, trailing-data check). Errors: `ErrTooLarge`, `ErrInvalidJSON` (wrapped). It does not validate values.
- `validate.go`: `ValidatePing(p, now)` returns the first failure as `*ValidationError{Path, Reason}`. The path is JSON-shaped, for example `contacts[3].fixes[0].x`. Helpers: `validateHeader`, `validateContact`, `validateFix`, `validateChart`, `validateKill`, `validateTime`, `validateCoord`, `validateText`.
- `limits.go`: caps and windows (`MaxContacts` 200, `MaxFixesPerContact` 50, `MaxCharts` 50, `MaxKills` 200, `MaxFixAge` 24h, `MaxFixFuture` 5m, `MaxClockSkew` 10m, and others).
- `ids.go`: `ParseGUID` (`Player|Creature|Pet|Vehicle-<n>-<HEX4..16>`, at most 64 bytes) and `IsUUIDv4`.
- `normalize.go`: `NormalizeName` produces the search key: lowercase, accents folded (Latin-1 and Latin Extended-A), combining marks dropped, whitespace collapsed.

## Boundaries
Imported by apiclient, apiserver, awswire, logparse/{kills,tracker}, store and its sqlite/dynamo/storetest subpackages, logger/internal/{app,pipeline}, viewer/internal/app, scripts/seed, tests/integration and testkit. `internal/archtest` forbids it from importing store, apiserver or ui.

## Invariants
- `ValidatePing` is the only gate. Decode first (size and shape), then validate (values), always with a caller-supplied `now`.
- Timestamps are epoch milliseconds. A fix, contact `lastSeen` or kill time must lie in [now-24h, now+5m]. `sentAt` must be within +/-10m of now.
- Coordinates are finite and in [0,100], for charts too.
- GUIDs are unique within one ping's contacts. A kill's killer and victim must differ. `mapId` must be positive.
- Text (name, raw, zone) is valid UTF-8, within its rune cap, with no control (Cc) or format (Cf) characters, so no zero-width or bidi overrides. `raw` may be empty; `name` and `zone` may not.
- The accepting path allocates no path strings (paths are built only on failure).

## Gotchas
- `DecodePing` expects the already-decompressed stream, so the limit also bounds gzip bombs.
- `ValidatePing` takes `Ping` by value but validates the slices in place. Only the first error is reported.
- `ValidatePing` does not check that `Charts` rectangles are ordered (x0<x1) or that chart `mapId`s are unique.
- `Source` is checked with a regex and a length check. The regex alone also caps it at 32.
- `NormalizeName` does not fold non-Latin scripts and does not do full Unicode NFD.
- `MaxContacts`/`MaxKills` checks come before per-item validation, so oversize pings fail cheaply.

## Tests
`decode_test.go` (round trip against `testdata/ping_example.json`, rejection table, limit boundary, read errors, gzip bomb), `ids_test.go`, `normalize_test.go`, and `validate_test.go` (table test, error paths, `TestLimits_MatchPlan` pinning the limit constants, enum validity). Run: `go test ./internal/domain/`.
