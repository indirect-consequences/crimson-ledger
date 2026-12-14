# Plan: Crimson Ledger as a native Overwolf app

Status: M0-M4 built in this folder (core, net, Scout, Ledger, shell UI, OPK packaging, CI job). Not yet run inside Overwolf: see section 9.

## 1. Decision
Overwolf "native" = a classic OPK web app (manifest + HTML/TS windows in Overwolf's Chromium; docs at dev.overwolf.com/ow-native), not ow-electron. Built with TypeScript, Vite (multi-page), Vitest. One OPK holds both apps; the Go server (`crimson-api`) is unchanged, so the wire contract (`internal/domain`) is the compatibility line.

## 2. Architecture
- **background window** (`is_background_page`): builds ScoutController + LedgerController from ports and keeps both running whichever tile is shown, even with the desktop window closed. Publishes `window.crimson`.
- **desktop window**: left app bar (Scout first, Ledger second, both mounted from launch, switching only toggles `hidden`), reads the controllers through `overwolf.windows.getMainWindow()`.
- **ports** (`src/platform/ports.ts`): `IoPort`, `GamePort`, `KeyValue`, `Transport`. Only `overwolf-adapters.ts` and `background.ts`/`desktop.ts` touch the `overwolf` global. Everything else runs under Node in tests.

| Go | TypeScript |
|---|---|
| `logparse/parser` | `core/parser.ts`, `core/units.ts` (same fixtures) |
| `tracker`, `kills`, `ruleset` | `core/tracker.ts`, `kills.ts`, `ruleset.ts` |
| `domain` + ValidatePing | `core/types.ts`, `core/validate.ts` |
| `apiclient` | `net/client.ts`, `retry.ts`, `errors.ts` |
| `pipeline` (batcher, queue, drain) | `core/batcher.ts`, `scout/outbox.ts` (IndexedDB), `scout/pipeline.ts` |
| `tailer` | `scout/tail.ts` over `overwolf.io.listenOnFile` |
| `viewer/data.Poller` | `ledger/poller.ts` |
| viewer web | `ledger/model.ts`, `radar.ts`, `maps.ts`, `app/ui/*` |

## 3. Pseudocode of the hot paths
```
tail:  every 5 s: name = newestLogName(io.dir(logsDir)); if name != current: stopListen(old); listen(name, skipToEnd=false)
line:  if catchingUp: t = lineTime(line); if t >= startTime-2s: catchingUp=false
                      else if !isContextLine(line): return        # only MAP_/ZONE_CHANGE rebuild context
       lines++; apply(parseLine(line)) ; bad lines skipped
tick (every uploadIntervalMs, never re-entrant):
       for ping in batcher.flush(now): validate(ping) ? outbox.push(json) : log(path only)
       loop: if now < nextAttemptAt: return
             body = outbox.peek(); if none: return
             try postRaw(body)  -> pop, backoff=0
             catch auth(401/403) -> state=error, throw KeyRejected (stop)
                   retryable    -> backoff = 1s doubling to 60 s, keep ping (same batchId)
                   other        -> pop, log code only
ledger: loop { sweep(ruleset, maxAge 900) ; 304 -> publish nothing ; fail n -> wait interval*2^n (<=120 s, +-10 %) ; auth -> stop }
```
`skipToEnd` is not used because it would lose MAP_CHANGE bounds; catch-up streams the old part cheaply (context lines only).

## 4. Test-driven standards
1. Red first: a failing test names the behaviour (Go test name or README invariant) before code.
2. Ports not mocks of globals; fakes live in `tests/helpers.ts`. No test touches the network, clock or Overwolf.
3. Table tests for parsers/validators; exact JSON paths asserted for validation errors.
4. Shared fixtures with the Go parser tests (same log bytes, same expectations). Next step: a golden test feeding `internal/testkit` roundtrip data through both implementations.
5. Gates (`npm run check`, CI `build-overwolf`): `tsc --strict` (+noUncheckedIndexedAccess), ESLint (no eval, no innerHTML, no non-null `!`), coverage >= 85 % lines on core/net/scout/ledger, manifest check, then package.
6. Invariants carried over as tests: key never in logs/status/errors, bounded memory (outbox 5 MiB, 50 activity lines, 4096 units), same batchId on retry, newest outbox entry always kept.

## 5. Best practices applied
Least privilege (`FileSystem` only, enforced by `check-manifest`); strict CSP meta on every page, no remote scripts, no inline scripts; API key never returned to the page after save (flag + mask); redirects refused; reproducible OPK (fixed mtime) with SHA-256; version single-sourced from `VERSION`; icons derived from `assets/icons`; zone maps copied from `viewer/maps` at build (no duplicate binaries in git).

## 6. Milestones
M0 scaffold + toolchain; M1 core port + tests; M2 net + Scout engine; M3 Ledger (poller, radar, list, bounty); M4 shell UI, packaging, CI; **M5 (open)** Ledger parity: trails, appearance editor, world map, clipboard copy; M6 Overwolf Store submission (icon, screenshots, review), signing.

## 7. CI
Job `build-overwolf` (tag-only, after `check`, parallel to the OS builds): `npm ci`, typecheck, lint, coverage gate, build, manifest check, tag == VERSION, package. `app-release` requires it, copies `crimson-ledger-overwolf-<v>.opk` into `release/` and appends its hash to `SHA256SUMS`.

## 8. Not ported (by design)
Native folder picker (type the path or auto-detect), OS clipboard helper, preflight/exit codes, Linux/macOS (Overwolf is Windows only; the Go desktop app stays for those).

## 9. Risks to verify on a real Overwolf install (not verifiable from docs alone)
- R1 CORS: self-hosted servers need to send CORS for the app origin, or be listed in `externally_connectable` (manifest currently lists localhost and AWS hosts). Fallback: route via `overwolf.web` HTTP API.
- R2 `listenOnFile` behaviour on very large logs and the exact `state` sequence; WoW class id 765 and `launch_events` (from docs search, unconfirmed for WoW).
- R3 module scripts (`type="module"`) under `overwolf-extension://`; fall back to an IIFE build if blocked.
- R4 IndexedDB/localStorage quota and the API key stored in plain app storage (no OS keychain available).
