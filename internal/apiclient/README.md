# internal/apiclient

The single HTTPS client both apps (scout/logger and viewer/ledger) use to talk to the API served by `internal/apiserver`. It handles transport security, retries, error shaping, and an ETag cache for reads. Safe for concurrent use.

## Public surface

- `New(Options) (*Client, error)` (`client.go`). `Options`: `BaseURL`, `APIKey`, `CAFile`, `UserAgent`, `Timeout` (per attempt, default 15 s), plus test seams `Now`, `Sleep`.
- `Check(ctx)` - GET `/v1/health`, no key needed (`client.go`).
- `PostPing(ctx, domain.Ping) (PingResult, error)` - POST `/v1/pings` (`ping.go`).
- Reads (`read.go`): `Sweep(SweepParams) SweepResult`, `Players(rs, text, limit)`, `Trail(rs, guid, TrailParams)`, `Bounty(rs, limit)`, `Charts()`.
- Errors (`errors.go`): `*APIError{Status, Code, Message, RequestID}`, `IsAuth` (401/403), `IsRetryable`, sentinels `ErrCrossHostRedirect`, `ErrTooManyRedirects`, `ErrResponseTooLarge`, `ErrNotJSON`.

## Request flow

`Client.do` loops: `build` (URL = base path + route, `Accept: application/json`, `User-Agent`, `Authorization: Bearer <key>` set per request, `If-None-Match` for cached reads) -> `http.Client.Do` -> `classify` (`retry.go`) -> either sleep and retry, or `finish`.

`finish`: transport error -> "cannot reach the server" (URL scrubbed from the error); 304 -> decode from cache (`etagCache`); body read capped at 4 MiB; non-2xx -> `errorFromBody` (parses the server's error shape; falls back to the `X-Request-Id` header); 2xx must be `application/json` else `ErrNotJSON`; decode (unknown fields allowed, wrong types are an error); store ETag + body when the call is `cached`.

## Retry policy (`retry.go`)

Max 5 attempts. Retryable statuses: 429, 502, 503, 504, plus network errors except context cancel and "permanent" ones (x509/TLS verification failures, refused redirects, not-JSON, too-large). Wait = `Retry-After` (seconds or HTTP date, capped 60 s) if present on a response, else exponential backoff 0.5 s * 2^attempt with +/-30 % jitter. The sleep honors ctx cancellation. `classify` does no I/O and is unit-tested as a table.

## Transport security (`transport.go`)

- `newBase` validates via `config.ValidateServerURL`: https only (http allowed for localhost), no userinfo. Trailing slash trimmed.
- TLS 1.2+, system roots plus optional `CAFile` PEM (for the self-signed LAN API from `crimson-api tls-selfsign`). There is no option to skip verification.
- Redirects: at most 2, must stay on the same scheme and host:port. The key is set per request, so a redirect can never carry it elsewhere.
- Uses `Proxy: ProxyFromEnvironment`, HTTP/2 attempted.

## Caching and compression

- `etagCache` (`cache.go`): LRU of 32 entries keyed by canonical path+sorted query. Only GET reads (`call.cached`) use it. A 304 without a cached entry is an error.
- `PostPing` gzips the body when it exceeds 1024 bytes (`Content-Encoding: gzip`). Retries resend the same bytes, hence the same `batchId`, so the server treats them as idempotent (a retried batch comes back `duplicate:true`).

## Secrecy

`Options` and `Client` implement `String`, `GoString`, `LogValue` hiding the key. `APIError` text is cleaned (control characters stripped, 200-rune cap, `secret.Redact`) before it can reach a screen. Server-supplied messages are untrusted.

## Invariants

- The API key is never logged, formatted, or sent on a redirect to another host.
- Every attempt replays identical request bytes.
- A response is never trusted beyond 4 MiB or without a JSON content type.

## Gotchas

- Zero-value params are omitted, and the server requires `ruleset` on ruleset-scoped reads (sweep, players, trail, bounty). Passing an empty `Ruleset` yields a 400 `invalid_request`.
- `Players` requires non-empty text server-side (`q` min length from `store.MinSearchRunes`).
- `Retry-After` on a transport-level error is ignored; only responses use it.
- `setInt` omits values <= 0, so `limit=0` means "server default".
- `SweepResult.NotModified` is true when data came from cache; sweep ETags are time-bucketed (5 s) server-side, so polling faster than that mostly gets 304s.
- `Trail` path-escapes the guid; the server validates it.
- Tuning the per-attempt `Timeout` interacts with 5 attempts: worst case wall time is several times the timeout plus capped waits; use ctx for an overall deadline.

## Tests

`go test ./internal/apiclient/`. `client_test.go` (httptest server: headers, retry table, Retry-After cap, batchId reuse, ctx cancel, redirects, oversize, content-type, 304 cache and bound, gzip threshold, key-leak checks, TLS `CAFile`), `retry_test.go` (backoff bounds, Retry-After parsing, `classify`, `IsRetryable`), `pem_test.go` (test helper), `bench_test.go`.
