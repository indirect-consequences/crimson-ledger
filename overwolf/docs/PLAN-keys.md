# Plan 2: "Generate Key" button (Scout and Ledger) with daily, IP-limited self-service keys

## Goal
A **Generate key** button in Scout settings (ingest key) and Ledger settings (view key) asks the API for a new key. A caller may create **one key per day per IP**. The previous key of that holder is **revoked** and moved, with timestamps, to a **key history** table.

## API
`POST /v1/keys/self` body `{ "scope": "ingest" | "view", "label": "<<=32 chars>", "replaces": "<current key id, optional>" }`. No bearer needed to bootstrap; if the caller sends its current key (`Authorization`), that key is the one revoked; otherwise `replaces` is the key id (id only, not secret) and it is revoked only if it was created from the same IP hash.
Responses: `201 {keyId, key, scope, createdAt, nextAllowedAt}` (the secret is shown once); `429 {error:{code:"key_rate_limited", nextAllowedAt}}` with `Retry-After`; `403` if self-service is disabled (`CRIMSON_SELF_KEYS=1` opt-in, default off for private servers).

## Pseudocode
```
handle(req):
  ip = clientIP(req)                    # API Gateway/Lambda sourceIp, or X-Forwarded-For only behind a trusted proxy setting
  h  = HMAC(serverSecret, ip)           # never store raw IPs
  now = clock()
  tx begin:
    last = limiter.get(h, scope)        # item: pk=ratelimit#h#scope, lastCreatedAt
    if last && now - last < 24h: return 429(nextAllowedAt = last+24h)
    old = (bearer key id | replaces)    # validated as above
    new = generateKey(scope)            # existing clk_<i|v>_<id>_<secret> format, hash stored
    put keys[new.id] = {hash, scope, createdAt=now, ipHash=h}
    if old: move keys[old] -> keyHistory[old.id] = {…old, revokedAt=now, revokedBy="self-rotation", replacedBy=new.id, createdAt=old.createdAt}
    limiter.put(h, scope, now, ttl=48h)
  tx commit (conditional write on limiter item so two racing requests cannot both win)
  audit log: keyId, scope, ipHash prefix only
```
Revoked keys fail auth immediately (key cache TTL must be <= 1 min, or the cache is invalidated on rotation).

## Storage (`database/`)
New table/collection `key_history` (pk `keyId`, attrs: scope, label, createdAt, revokedAt, revokedBy, replacedBy, ipHash). DynamoDB: add to the CloudFormation template and `crimson-db` (`keys history` list command); local/SQLite equivalent in `internal/store`. Rate-limit items reuse the existing `dynamolimiter` pattern with a 24 h window and TTL.

## Clients
- Go desktop (`logger/module`, `viewer/module`): new binding `<app>.generateKey` -> `apiclient.GenerateKey(ctx, scope, label)`; the page shows the key once with a copy button, saves it through the existing settings path, and displays `nextAllowedAt` on 429.
- Overwolf: `ApiClient.generateKey()` + a button in `scout-ui.ts` / `ledger-ui.ts`; the new key goes straight into `SettingsStore` and is never rendered again (only the mask).
- Confirm dialog: "This revokes your current key."

## Tests first
API: first call 201 and key works; second call same IP/scope within 24 h -> 429 with correct `nextAllowedAt`; different IP ok; old key 401 after rotation and present in history with `revokedAt`, `replacedBy`; concurrent requests -> exactly one 201; scope isolation (ingest vs view limits independent); `replaces` of a key from another IP is not revoked; disabled flag -> 403; raw IP never persisted; secret never logged (`secret.Redact`).
Clients: button disabled while pending; 429 message shows time; key never in DOM after save; Overwolf and Go use the same fixtures.

## Risks
Shared IPs (NAT/VPN) block legitimate users for a day: keep an admin override (`crimson-api keys create`). Spoofable `X-Forwarded-For` unless trusted-proxy config is explicit. Unauthenticated key minting enables abuse: keep opt-in, add global daily cap and quota per ruleset.
