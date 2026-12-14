# api/cmd

Three `main` packages that host `internal/apiserver`.

## crimson-api (local, `crimson-api/`)

Subcommands (`main.go`, `run` returns the exit code: 0 ok, 1 runtime, 2 usage):

| Command | File | Purpose |
|---|---|---|
| `serve [--listen ADDR] [--insecure-lan]` | `serve.go` | run the API (default listen `127.0.0.1:8443` from `api.json`) |
| `keys create --scope ingest\|view --label NAME [--expires 90d]` / `list` / `revoke <id>` / `rotate <id>` | `keys.go` | key management against the local store |
| `tls-selfsign --host H [--host H...] [--force]` | `tls.go` | write `<home>/tls/server.crt` + `server.key` (ECDSA P-256, 365 days, 0600/0700) |
| `healthcheck [--url URL]` | `healthcheck.go` | exit 0 if `/v1/health` answers 200 (distroless container probe) |
| `version` | `main.go` | version is stamped via `-ldflags -X main.version` |

`IO` (`main.go`) injects stdout, stderr, clock, random source and test seams (`Ready`, `NoKeyCache`, `PruneEvery`, `DrainBudget`) so tests use no globals.

### serve flow

`config.Load("api.json", config.APIDefaults)` -> `chooseBindMode` (`bind.go`) -> `loadTLS` -> `openStore` (SQLite only; `store != sqlite` is rejected, DynamoDB is for the Lambda) -> `buildHandler` (pepper via `config.LoadOrCreatePepper`, options from config) -> listen (wrapped in TLS if configured) -> `announce` banner (suggests `keys create` when no keys exist) -> prune goroutine (on start, then hourly, deletes data older than `retention_days`) -> `serveUntilDone` (graceful drain, default 10 s).

HTTP server limits: ReadHeaderTimeout 5 s, Read/Write 15 s, Idle 60 s, MaxHeaderBytes 16 KiB.

### Binding rules (`bind.go`)

Loopback: plain http. TLS configured (`tls_cert`): TLS anywhere. Non-loopback without TLS: refused unless `--insecure-lan` (warns on every start) or env `CRIMSON_LEDGER_BEHIND_CONTAINER=1`. An empty host (`:8443`) counts as non-loopback. DNS names other than `localhost` count as non-loopback.

### keys

`issue` calls `apiserver.GenerateKey`, stores only the record, prints the token alone to stdout and advice to stderr. `rotate` issues a new key with the same scope, label and original lifetime span, then disables the old one (if disabling fails the error says both keys are active). `--expires` accepts `Nd` or any Go duration, max 10 years; labels are at most 64 runes with no control characters. `revoke` takes effect on a running server within the key cache TTL (30 s).

## crimson-api-lambda

`awswire.Public(awswire.InitAWS(env), awswire.Logger(), time.Now)` started with `lambda.Start`. Config from environment (`TABLE`, `PEPPER_PARAM`).

## crimson-api-admin

Lazy-initializes `awswire.NewAdmin` under a mutex and delegates to `Admin.Handle`. Init failure returns `{Status:503, Error:"not ready; try again"}` instead of crashing. No public URL; invoke with the AWS CLI.

## Invariants

- Stdout carries only machine-readable output (the token); everything else goes to stderr.
- Created files are private (config group-readable is refused at serve; key/cert 0600).
- Self-signed cert writes the key before the cert, and refuses to overwrite without `--force`.

## Gotchas

- `serve` and `keys` both read `api.json` from the Crimson home in the current environment; they must point at the same home or key operations hit a different database.
- Keys created while the server is running: new keys work immediately (misses are not cached), revocations lag up to 30 s.
- Clients must trust the self-signed certificate (`ca_file`).
- `healthcheck` trusts only `tls_cert`, and a wildcard bind is probed via 127.0.0.1.

## Tests

`go test ./api/cmd/...`: `main_test.go` (usage, loopback, bind mode), `serve_test.go` (refusals, defaults, file perms, timeouts, graceful shutdown), `keys_test.go` (no secrets in DB, expiry parsing, revoke/rotate), `tls_test.go`, `healthcheck_test.go`; shared helpers in `helpers_test.go`. The Lambda mains have no tests.
