# tests/

Black-box HTTP test suites that run against a **real, running `crimson-api`** (not in-process fakes). Unit tests live next to the code; this directory holds only the two cross-component suites:

| Dir | Plan task | Purpose |
|---|---|---|
| `integration/` | T18 | A: correct usage works; B: bad requests are rejected uniformly; C: the `apiclient` survives a faulty or hostile server |
| `abuse/` | T19 | Bad-actor suite. Every test is an attack with an ID (`X101`...). **A test passes when the attack fails.** |

`abuse` imports `crimson-ledger/tests/integration` for `Target` and `FromEnv`, so the guards are shared.

## Build tags

All `*_test.go` files that need a live server carry `//go:build integration`, so a plain `go test ./...` skips them. Exceptions, which run in normal CI (`make check`, `make test`):

- `integration/target.go` and `integration/target_test.go`: the target guards and their unit test (`TestFromEnv_Guards`).
- `abuse/actors.go` and `abuse/actors_test.go`: raw-HTTP actors and the leak detector (`TestLeaksFindsSecretsAndInternals`, `TestUniformErrorShape`, `TestSendRawSendsExactBytes`).

## How to run

Local target, the normal way (builds `crimson-api`, starts throwaway SQLite instances in a temp home, mints keys into process env only, runs, tears down):

```sh
make it-local                 # scripts/it-bootstrap.sh -> ./tests/integration/...
make abuse-local              # scripts/abuse-local.sh  -> ./tests/abuse/...
scripts/it-bootstrap.sh -run TestB05 -v    # extra args are passed to go test
IT_KEEP=1 make it-local       # keep the temp work dir (prints its path)
```

Needs bash, curl, python3 (free-port pick), Go. On Windows use WSL or Git Bash.

`make it-fault` runs only `TestC_*` but does **not** bootstrap anything: `TestMain` still calls `FromEnv`, so the `CL_*` variables below must already be exported (it exits 2 otherwise). The C tests themselves use an in-process fault server, but the harness still demands the env.

## Environment contract (`integration.FromEnv`)

| Variable | Meaning |
|---|---|
| `CL_I_UNDERSTAND_THIS_WRITES_DATA=yes` | mandatory; suite refuses otherwise |
| `CL_TARGET` | `local` or `aws` |
| `CL_URL` | base URL. `local` must be loopback; `aws` must be https **and** listed in `CL_IT_STACK` (default `.it-stack.json`, `{"urls":[...]}`) so a pasted production URL is refused |
| `CL_INGEST_KEY`, `CL_VIEW_KEY` | required; keys never go through flags |
| `CL_TRUST_XFF=1` | server trusts `X-Forwarded-For`; tests then give each case a private client IP (lockout is per IP) |
| `CL_RATE_URL`, `CL_RATE_INGEST_KEY` | second instance with default 120/min limit (B17, X501) |
| `CL_API_BIN`, `CL_HOME` | local binary and home for key lifecycle tests (A16, B03) |
| abuse only: `CL_LOCK_URL` | instance ignoring XFF for the brute-force lockout (X105) |
| abuse only: `CL_FLOOD_INGEST_KEY` | dedicated ingest key; X404 exhausts its hourly cap |
| abuse only: `CL_API_PIDS` | server PIDs, X803 inspects `/proc` for secrets in args/env |

The bootstrap scripts start: `main` (rate limit 1,000,000, trusts XFF), `rate` (120/min, ignores XFF), and for abuse also `lock` (ignores XFF).

## Integration suite contents

- `a_good_test.go` A01-A20: health, ingest plain/gzip, duplicate batch, sweep + conditional GET, player search, trail pagination, bounty ranking, first-write-wins charts, out-of-order pings, ruleset isolation, max-size ping, concurrent ingest/reads, key scopes and lifecycle, response hygiene. A19 (persistence via compose restart) and A20 (DynamoDB TTL) are **always skipped** (see Gotchas).
- `b_bad_requests_test.go` B01-B21: uniform auth failures, revoked/wrong-scope keys, malformed/unknown-field bodies, limits off by one, bad identifiers, content-type/encoding, oversize body/headers, query abuse, wrong methods and no CORS, unknown routes, lockout (B16), rate limit (B17), slowloris (B18, local only), flood (B21, aws only, skipped).
- `c_faulty_api_test.go` `TestC_*`: apiclient against 5xx sequences, huge Retry-After, slow headers, bad bodies, schema drift, huge bodies, cross-host redirect, evil strings, bad TLS cert, plain-HTTP to non-loopback, https downgrade.
- `helpers_test.go`: shared client (no redirect following, 20 s timeout), `runID` salt, payload builders.

## Abuse suite contents

Test IDs map to classes: X1xx authentication, X2xx authorization, X3xx exfiltration/query abuse, X4xx data poisoning, X5xx resource exhaustion, X6xx transport/MITM and hostile bodies, X8xx local host (file perms, secrets in process args).

`actors.go` has `Anonymous`, `ViewKeyHolder`, `IngestKeyHolder`; they send hand-built HTTP/1.1 over raw TCP (`Raw`) so duplicate headers, `//` paths, `%00` and bad framing go out unnormalised. `Leaks` scans every response for secrets and internals (stack traces, paths, hashes); `do()` runs it on every call. Reports go to `docs/security/findings.md`; `scripts/stride-check.sh` verifies each `Xnnn` cited in the threat model exists.

## Gotchas

- Tests **write data** to the target. Only point at throwaway instances. The `aws` stack file guard exists for this reason.
- `bootstrap_aws.sh` (named in the guard error) does not exist in the repo; the AWS half of both suites is unrun (F18-1).
- X404 consumes a key's hourly ingest cap; don't reuse its key. X105 locks out its client IP; hence the dedicated `lock` instance.
- Revocation is enforced only after a ~30 s key-cache window (X107 takes that long). X502 about 15 s.
- X106 (key-id timing, ~1.5x) is a documented, accepted finding.
- X803 skips on non-Linux (no `/proc`).
- Always use `-count=1`; the scripts do. Cached results hide server-side state changes.
- Test comments use `Xnnn`/`Annn`/`Bnnn` IDs; keep them stable, the threat model cites them.
