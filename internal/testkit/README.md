# internal/testkit

Shared test harnesses (task T17). Only `_test.go` files may import it; `internal/archtest` enforces that for shipping binaries (api, viewer, logger).

## Key pieces
- `doc.go`: `T` interface (subset of `*testing.T`) so helpers can be tested with a recorder.
- `clock.go`: `Epoch` (2026-11-17T12:00Z), `FakeClock` (`Now`, `Advance`, `After`; mutex-safe, buffered channels).
- `home.go`: `TempHome(t)` sets `CRIMSON_LEDGER_HOME` to a fresh 0700 dir.
- `ping.go`: valid-by-default builders `APing`, `AContact`, `AFix`, `AChart`, `AKill` plus option funcs (`WithBatchID`, `WithContacts`, `WithFixes`, `WithT`, ...). Unique UUIDv4 and GUIDs come from a process-wide counter.
- `session.go`: `GenerateSession(seed, SessionOptions)` returns deterministic combat-log lines (SPELL_CAST_SUCCESS) and the pings a perfect logger would upload.
- `httpx.go`: `NewTestAPI(t, store, clock)` starts the real `apiserver` on an httptest server, with a SQLite store by default, and returns ingest and view `Keys`. Exports `Pepper`.
- `golden.go`: `Golden` and `GoldenWithUpdate`, compared with `testdata/golden/<name>.golden`; the `-update` flag rewrites.
- `canary.go`: `Canary` key and `AssertNoCanary(t, outputs...)` for leak tests.
- `faultapi/`: `faultapi.New(t, opts...)` adversarial loopback server with modes (Status, SlowBody, SlowHeaders, Truncate, WrongContentType, HugeBody, Redirect, RetryAfter, Flaky, SchemaDrift, EvilStrings, NaNCoords, DeepJSON, CloseMidBody, TLSBadCert, HTTPDowngrade). Exposes `URL`, `Client()`, `Requests()`, `Close()`.

## Boundaries
Imports config, domain, secret (tests), apiserver, store, store/sqlitestore. Imported by archtest (string rules only) and tests/integration plus unit tests elsewhere. Because non-test files import `testing` and apiserver, never import it from production code.

## Invariants
- Builders return valid values at `Epoch`; each `With*` option should break exactly one field.
- `GenerateSession` is deterministic per seed, and its pings pass `domain.ValidatePing` at the end of the session (`sentAt` = minute end).
- faultapi binds 127.0.0.1 only, one fault per server, and `Close` releases delayed requests.

## Gotchas
- Builder IDs depend on a global counter, so values are unique but depend on test order within a binary.
- Pings are valid only if validated with `now` near `Epoch`; pair them with `FakeClock`.
- `TempHome` uses `t.Setenv`, so no `t.Parallel()`.
- Golden files live in the calling package's `testdata/golden`. The `-update` flag is registered globally on import.
- `Canary` format must match `secret.Redact`'s pattern.
- `NaNCoords` emits deliberately invalid JSON. `Redirect` option is wired to `cfg.to`, and the handler treats a request whose path equals `to` as the target.
- `NewTestAPI` calls `GenerateKey` with `rand.Reader` (tokens differ per run).

## Tests
`testkit_test.go` (fake clock, TempHome, canary, golden, builders, session determinism, `NewTestAPI` round trip), `httpx_test.go`, `session_parse_test.go` (session lines parse to the expected players), `faultapi/faultapi_test.go` (all modes, TLS and downgrade). Run: `go test ./internal/testkit/...`.
