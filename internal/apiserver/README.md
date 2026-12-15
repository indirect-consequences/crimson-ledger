# internal/apiserver

The Crimson Ledger HTTP API core: a single `http.Handler` shared by the local server (`api/cmd/crimson-api`) and the AWS Lambda adapter (`internal/awswire`, via `api/cmd/crimson-api-lambda`). It owns routing, API-key authentication, rate limiting, request/response shaping, security headers and logging. Persistence is behind `store.Store`; nothing here knows SQLite or DynamoDB (except `dynamolimiter.go`, which needs DynamoDB for the shared rate counter).

## Entry point

`New(Deps) (http.Handler, error)` in `server.go`. `Deps` carries `Store`, `Pepper` (>= 32 bytes, else error), optional `Limiter` (default `MemoryLimiter`), `Now`, `Log` (nil discards) and `Options` (`options.go`: body limit 256 KiB, 120 req/min, key cache TTL 30 s, `TrustProxyHeaders`, `Version`). `Options.Validate` rejects out-of-range values. New refuses weak config rather than starting insecurely.

## Routes (`routes.go`, one row per endpoint: pattern, required scope, handler)

| Route | Scope | Handler |
|---|---|---|
| `GET /v1/health` | none | `health.go` (never touches the store; returns `{ok, version}`) |
| `POST /v1/pings` | ingest | `handlePing` (`ingest.go`) |
| `GET /v1/sweep` | view | `handleSweep` (`read.go`) |
| `GET /v1/players?q=` | view | `handlePlayers` |
| `GET /v1/players/{guid}/trail` | view | `handleTrail` |
| `GET /v1/bounty` | view | `handleBounty` |
| `GET /v1/charts` | view | `handleCharts` |

Contract: `api/openapi.yaml`. Only GET and POST are routable.

## Auth (`auth.go`, `keys.go`, `keycache.go`)

- Token format `clk_<i|v>_<8 char id [a-z0-9]>_<43 char base64url secret>`; scope letter i = ingest, v = view. `ParseKey`, `GenerateKey`, `HashSecret` (HMAC-SHA256 with the pepper), `VerifyKey` are in `keys.go`. The store holds only the hash.
- `server.authenticate` -> `principal`: parse, look up id (via `keyCache`), always compute the HMAC and constant-time compare (against `dummyHash` when the id is unknown) so unknown id, malformed token and wrong secret cost the same. All failures of that kind return one identical 401 body plus `WWW-Authenticate: Bearer`. 403 `key_disabled` / `forbidden` (wrong scope) are only reachable after the secret verified (no existence oracle).
- `keyCache`: key records cached for `KeyCacheTTL` (30 s), max 1000 entries, misses never cached. Revocation therefore takes up to 30 s to reach a running server. `touch` writes `last_used_at` at most once per key per 10 min; failure is only logged.
- `PrincipalFrom(ctx)` gives handlers the `Principal{KeyID, Scope, Label}`.

## Request flow (`middleware.go`, `handler()`)

Outermost to innermost: `requestID` (X-Request-Id, 8 hex) -> `accessLog` -> `recoverPanics` (500 JSON) -> `securityHeaders` (nosniff, `Cache-Control: no-store`) -> `clientIP` -> `preAuthLimit` (failed-auth lockout check, then per-IP limit) -> `dispatch` (own 404/405 with the JSON error shape; non-canonical paths are 404; 405 sets `Allow`) -> per route: `authenticate` -> `keyLimit` (per key id) -> `bodyLimit` -> handler. `/v1/health` skips auth and key limit.

Rate limiting (`ratelimit.go`, `dynamolimiter.go`): `Limiter` interface. `MemoryLimiter` is a token bucket (burst = limit/6, 10 000 bucket cap). `DynamoLimiter` is a fixed-window counter (`PK RL#<key>#<window>`, `SK -`, TTL) shared across Lambda containers. A limiter error fails closed: 503 + `Retry-After: 2`. `failedAuthTracker`: 10 failed auths per 5 min lock the IP for 5 min (429).

Client IP: `RemoteAddr`; with `TrustProxyHeaders` the LAST `X-Forwarded-For` entry only (never earlier, forgeable ones).

## Ping ingest (`ingest.go`, `quota.go`)

Order (each step can only reject): auth -> Content-Type must be `application/json` (415) -> size limit and `Content-Encoding` (empty/identity/gzip; gzip must be exactly one member, decompressed under the same limit) -> `domain.DecodePing` + `ValidatePing` (400 `invalid_ping`, field path only) -> per-key hourly quota (`quota.over`; 2000 kills, 5000 distinct contacts, 429 with the wait) -> `store.ApplyPing` under a 10 s timeout. Duplicate batch -> `{accepted:true,duplicate:true}` and the quota is NOT charged; success charges the quota and returns counts. Quota is in-memory, per Lambda container. Before the quota check `domain.StripInstancedPvP` drops everything seen in a battleground or an arena (UiMap id of a fix or kill, or the zone name of a chart in the same ping; tables and evidence in `internal/domain/pvpzones.go`): a ping with nothing left is answered `{accepted:true,filtered:N}` without touching the store, otherwise `filtered` counts the dropped fixes and kills. `warnOnChartChanges` only logs when a ping's map rectangle differs from the stored one (store keeps the first).

## Reads (`read.go`, `query.go`, `etag.go`)

- `strictParams`: query string <= 1024 bytes; unknown, repeated or malformed params are 400 naming the param. `ruleset` (normal|pvp|rp|rppvp) is required on every ruleset-scoped read; no "all".
- Typed parsers `parseSweep/Players/Trail/Bounty` return types implementing `readQuery` (`scope`, `canonical`, `timeBound`). Defaults/limits: players 20/`store.MaxPlayerRows`, trail 500/`MaxTrailRows`, bounty 25/`MaxBountyRows`, search 24 runes max.
- `serveRead` (generic skeleton): parse -> `store.Version(ruleset)` -> ETag -> 304 if `If-None-Match` matches -> fetch -> JSON -> `writeTagged` (gzip when body >= 1 KiB and client accepts). ETag = `W/"<ruleset>.<version>.<fnv64 of canonical query>"`; time-bound queries (sweep) also hash a 5 s clock bucket. Cache-Control `private, max-age=0, must-revalidate`.
- `/v1/charts`: ETag from body hash, `private, max-age=3600`.
- Unknown guid on trail -> 404 (`store.ErrNotFound`). Empty lists encode as `[]` (`nonNil`).

## Errors (`errors.go`)

One shape: `{"error":{"code","message","requestId"}}`. Codes: invalid_request, invalid_ping, unauthorized, forbidden, key_disabled, not_found, method_not_allowed, too_large, unsupported_media_type, rate_limited, unavailable, internal. `writeError` messages must be written by us, never `err.Error()`. Store timeout -> 503 + Retry-After; other store errors -> 500 without detail (`internal`, `storeError`).

## Logging (`logging.go`)

`redactingHandler` wraps the supplied logger and runs every message and string/any attr through `secret.Redact`, so keys never reach logs. Bodies are never logged.

## Invariants

- No 401 variant reveals whether a key id exists; 403 states only after a verified secret.
- Pepper >= 32 bytes; never rotated (all keys would die).
- Limiter or store outage fails closed (503), never open.
- Error text never contains internal error strings.
- Auth runs before the body is read; `/v1/health` is the only open endpoint.
- No CORS headers, ever.

## Gotchas

- Revocation latency up to `KeyCacheTTL` (30 s); `Opts.KeyCacheTTL = 0` disables the cache (tests, `IO.NoKeyCache`).
- Ping quotas and `MemoryLimiter` are per process; on Lambda each container counts separately (the per-IP/key request limit uses `DynamoLimiter` there; quotas do not).
- The failed-auth tracker is in memory only and keyed by the client IP, so correct `TrustProxyHeaders` matters (wrongly on = forgeable IP; wrongly off behind a proxy = all clients share one IP).
- `routes.go` comment mentions T06/T07 "adding rows"; the table is already complete.
- `route.scope == ""` means public; adding a route without a scope silently makes it unauthenticated.
- Trail `since` is exclusive (handler passes `Since+1` to the store).

## Tests

`go test ./internal/apiserver/`. `server_test.go` (auth, lockout, headers, routing, key cache, log redaction, `New` validation), `ingest_test.go` (responses, gzip, quotas, timeouts, store errors), `read_test.go` (golden shapes, strictness, ETag, scopes, charts), `keys_test.go`, `ratelimit_test.go`, `dynamolimiter_test.go` (fake `counterAPI`), `bench_test.go`. Tests inject `Now` and a fake store; no network.
