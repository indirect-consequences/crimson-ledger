# Go plan G3: "Generate key" button, one key per day per IP, history of revoked keys

Status: done for SQLite + API + clients + buttons; DynamoDB `Rotate`/`History` return `ErrUnsupported` (HTTP 501) and are still to do; `crimson-db keys history` is still to do. `replaces` was dropped from the request: only a valid bearer key of the same scope is revoked. Enable with `"self_keys": true` in api.json. Scope: `internal/apiserver`, `internal/store/*`, `internal/apiclient`, `logger/*`, `viewer/*`, `api/deploy`, `database`.

## API
`POST /v1/keys/self` `{scope:"ingest"|"view", label?, replaces?}`; enabled only when `CRIMSON_SELF_KEYS=1`. Auth: if a valid bearer key of the same scope is sent it is the key to revoke; otherwise no key is revoked (a `replaces` id is **not** trusted alone). Result `201 {keyId,key,scope,createdAt,nextAllowedAt}` (secret shown once); `429 key_rate_limited` with `Retry-After` and `nextAllowedAt`; `403 self_keys_disabled`.

## Rate limit
One success per `(HMAC(pepper, ip), scope)` per 24 h. Raw IPs are never stored. Atomic: SQLite transaction; DynamoDB conditional put on `PK=KEYLIMIT#<h>#<scope>` with TTL 48 h. Client IP from the existing trusted-proxy logic only.

## History
`key_history(key_id, scope, label, created_at, revoked_at, revoked_by, replaced_by, ip_hash)`. Rotation = in one transaction: insert new key, copy old to history, delete (or disable) old, update limiter. `crimson-db keys history` lists it. Disabled keys fail auth immediately (key cache invalidated).

## Store interface
`KeyStore` gains `Rotate(ctx, RotateInput) (RotateResult, error)` (atomic, returns `ErrRateLimited` with next time) and `History(ctx) ([]KeyHistoryRecord, error)`.

## Clients
`apiclient.GenerateKey`; `logger`/`viewer` bindings `generateKey` (saves the key through settings, never returns the secret to the page); a **Generate key** button in each Settings page with a confirm; 429 text "one key per day".

## Tests first
Contract suite for both stores: first call ok, second same ip/scope 429 with next time, other ip ok, scopes independent, old key rejected after rotation and present in history with timestamps, concurrent calls -> exactly one winner, raw IP never persisted. API tests: disabled flag, bearer of wrong scope, secret redaction. Client/page tests.
