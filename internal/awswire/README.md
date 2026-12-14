# internal/awswire

Wiring for the two Lambda functions so their `main.go` files stay tiny and testable with fakes (`doc.go`).

## Key types and functions
- `public.go`: `Env{Table, PepperParam}`, `Backends{Store, Limiter, Pepper}`, `PublicFunc`, and `Public(initFn, log, now)`. It lazily runs `initFn` under a mutex on the first request, builds `apiserver.New` (with `DefaultOptions`), wraps it with `httpadapter.NewV2` (API Gateway HTTP API payload v2), and proxies. If init fails, it returns 503 JSON with `Retry-After: 5` and retries init on the next request.
- `aws.go`: `EnvFromOS` (TABLE, PEPPER_PARAM), `Logger` (slog JSON to stdout), `InitAWS(env)` (real DynamoDB store, DynamoDB limiter, SSM pepper), `NewAdmin`.
- `pepper.go`: `LoadPepper(ctx, ssmAPI, name)` reads a SecureString parameter (with decryption), expects standard base64 of at least 32 bytes. Errors never include the value.
- `admin.go`: `Admin.Handle(ctx, raw)` for the IAM-only admin Lambda. Commands `keys.create|list|revoke|rotate`. Types `AdminRequest`, `AdminResponse`, `AdminKey`. Always returns a response (status inside the body) and a nil error for handled failures.

## Boundaries
Imported only by `api/cmd/crimson-api-lambda` and `api/cmd/crimson-api-admin`. Imports apiserver, store, store/dynamostore, domain (via tests) and the AWS and Lambda SDKs.

## Invariants
- Fail closed: no pepper means no service (503), never unauthenticated operation. Public never answers without auth.
- Admin events are strict JSON (unknown fields rejected, max 4096 bytes). Scope must be `ingest` or `view`; label is required, at most 64 runes, no control characters; `expiresDays` 0 (never) to 3650.
- A token is returned only in the create/rotate response. It is never logged and never listed (`AdminKey` has no hash).
- `rotate` creates the new key first, then disables the old one, and keeps the old key's scope, label and lifetime (`ExpiresAt - CreatedAt`).
- Client IP for rate limiting comes from API Gateway `requestContext.http.sourceIp`.

## Gotchas
- `minPepperBytes` (32) is duplicated from apiserver by hand. Keep them in sync.
- If `rotate` creates a key but fails to disable the old one, the response is 500 with the new token and ID plus a message to revoke the old one by id. Do not discard the token.
- `Admin.Rand` is optional (defaults to crypto/rand). `Now` and `Log` must be set (`NewAdmin` does so); a nil Log panics on failure paths.
- `dec.More()` is used for the trailing-data check in `Handle`, which is weaker than a token/EOF check.
- Retry of init holds the mutex during `initFn`, so concurrent cold requests serialise.
- Business HTTP errors are in the body `status`, not the Lambda error return.

## Tests
`awswire_test.go`: public handler event table, client IP from source IP, cold-start fail-closed and recovery, admin create/list never leak secrets, rotate/revoke, bad events, `LoadPepper` cases (all with fakes). Run: `go test ./internal/awswire/`.
