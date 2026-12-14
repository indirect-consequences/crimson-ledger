# internal/secret

Small helpers that keep API keys out of the UI, logs and error text. Single file: `secret.go`.

## Key functions
- `Mask()` returns a fixed 12-bullet placeholder, so the key length does not leak.
- `Redact(s)` replaces the secret part of every `clk_<i|v>_<8 id>_<20+ chars>` in `s` with `[redacted]`, keeping the key id. Output uses `clk_x_...`, so a redacted key no longer matches the pattern and `Redact` is idempotent.
- `Equal(a, b)` compares in constant time (`crypto/subtle`).

## Boundaries
Stdlib only. Imported by apiclient, apiserver, ui/settings, logger/internal/app, viewer/internal/app and testkit (canary check).

## Invariants
- The key format here (`clk_[iv]_[a-z0-9]{8}_...`) must stay consistent with `config.apiKeyPattern` and `apiserver.GenerateKey`. The secret is matched from 20 characters, looser than the exact 43 that config requires, so truncated keys are still hidden.

## Gotchas
- `Redact` only recognises the `clk_` format. It is not a general secret scrubber.
- `Equal` leaks length equality (ConstantTimeCompare returns early on differing lengths); fine for fixed-length tokens.
- `testkit.Canary` relies on matching this pattern.

## Tests
`secret_test.go`: fixed mask length, redaction table, idempotence, `Equal`. Also `testkit.TestCanary_IsRecognisedAsAKeyByRedact`. Run: `go test ./internal/secret/`.
