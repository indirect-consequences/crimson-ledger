# logger (Crimson Scout)

The scout: one of the two apps inside the `crimson` desktop executable. It follows the WoW combat log, extracts player contacts, positions and kills with `internal/logparse`, and uploads them as `domain.Ping` batches to the Crimson Ledger server. `doc.go` is a package stub.

## Layout

| Path | Role |
|---|---|
| `module` | The shell adapter (`module.New()`, id `scout`): binds the page functions as `scout.<fn>`, auto-starts uploading in `Start` (never during `--selftest`), stops in `Stop`. There is no Scout executable: the app runs inside `crimson` (`shell/cmd/crimson`), registered first (the default tile). |
| `internal/app` | State machine and the functions the page can call. |
| `internal/pipeline` | The engine: tail, parse, batch, queue, upload. |
| `web` | Embedded page (`index.html`, `app.css`, `app.js`) exposed by `web.Assets()`. |

## Data flow

```
tailer.Follower --line--> [chan 1024] parse --Event--> [chan 1024] batch --Ping--> [chan 1024] upload
                                                          |                           |
                                              Batcher{Tracker, kills.Detector}   Queue (disk) -> apiclient.PostPing
```

Stages are goroutines in `pipeline.Pipeline.Run` (`pipeline/pipeline.go`) joined by bounded channels, so a slow server slows the tailer rather than growing memory.

1. `tail`: `Source.Run` pushes each line into `lines` (honours ctx).
2. `parse`: `parser.ParseLine(line, nil)`; bad lines are skipped silently; `Stats.Lines` counts every line.
3. `batch` (`batcher.go`): `Batcher.Apply` feeds the `Tracker` and the `kills.Detector`; ruleset is auto-detected from raw names unless configured. A ticker (`Interval`, default 2 s) calls `Flush`, which asks the tracker for changed contacts, splits them into pings of at most `MaxContacts`, attaches pending kills (at most `domain.MaxKills` per ping, on the first pings) and charts for the maps used. Each ping gets a fresh UUIDv4 `batchId` from `Rand`.
4. `upload`: `enqueue` validates (`domain.ValidatePing`), JSON-encodes and pushes to the disk `Queue`; `drain` sends oldest first.

### Upload and retry rules (`pipeline.drain`, `upload`)

| Outcome | Action |
|---|---|
| success | `Pop`, `PingsSent++`, state Uploading |
| `apiclient.IsAuth` (401/403) | state Error, `Run` returns `ErrKeyRejected` |
| `IsRetryable` | keep the ping, state Error ("Can't reach the server"), exponential backoff 1 s up to 1 min (real time, not log time) |
| other API error | ping is dropped, activity line shows the error code only |
| undecodable queue file | dropped |

The retry reuses the stored file, so a retried ping has the **same `batchId`** (`TestPipeline_RetriesWithSameBatchID`). On stop, the channel closes, `finalFlush` makes one drain attempt bounded by 3 s.

### Queue (`pipeline/queue.go`)

FIFO of files named `%020d.ping` in the outbox (`<home>/data/outbox`), mode 0700 dir and 0600 files, bounded to 5 MiB. When over the bound the oldest are dropped and counted in `Dropped`; the newest entry is always kept, even if oversized. Only names and sizes are held in memory. On open it adopts leftovers from a previous run (numeric names only) and continues the sequence. Corrupt or empty files are removed on `Peek`. Mutex-guarded.

## internal/app

`app.App` (`app.go`) owns settings, start/stop and the polled `Status`. States: idle, connecting, watching, uploading, paused, error (`pipeline` itself only knows watching/uploading/error).

- `Deps` are the seams for tests (backend, config loader, client factory, source factory, outbox dir, discover, picker, clock, rand). `RealDeps()` wires production (`tailer.NewFollower("scout", ...)`, `config.Load("logger.json", ...)`).
- `Start`: serialised by `startMu`; no-op if already running; loads config, resolves logs dir (config, then `DiscoverLogsDir`), builds client, `Check` (10 s). Only an auth failure aborts; an unreachable server just logs and the pipeline retries. Then opens the queue, builds the pipeline and runs it in a goroutine.
- `Stop` cancels and waits up to 5 s for `run` to finish (the pipeline's own bound is 3 s). `run` ends in Paused (stopped) or Error (key rejected).
- `Log` redacts through `secret.Redact`, prefixes time, keeps the last 50 lines.
- `module.Start` runs `app.Start` in a goroutine (through the shell's `r.Go`) so the window never waits on a dead server; only when `app.AutoStartWanted()` (`AutoStartUpload` set and an API key exists).
- `discover.go`: per-OS candidate WoW log folders. `picker.go`: native folder dialog via zenity / osascript / PowerShell (5 min timeout; failure means "nothing chosen"; no zenity gives `ErrNoPicker`, treated as empty). `strings.go`: every user-visible Go string.
- Bound page functions (`Register`): settings bindings, `getStatus`, `pickFolder`, `defaultLogsDir` synchronously; `start` and `stop` asynchronously (they block for seconds).

## web

`web/web.go` embeds three files and returns `page.Assets`. `app.js` polls `getStatus` every second and renders counters, state dot and the (reversed) activity list using `textContent` only. `toggle` saves settings first, then starts. Settings fields beyond the typed ones travel in an `extra` map (`logs_dir`, `upload_interval_ms`). There is no source-name setting: the label sent as `source` is derived from the combat log (`domain.DeriveSource`: the log owner and realm, e.g. `Ann-Realm`, or `scout-<hex>` from the API key id until the owner is seen). Old `source_name` entries in `logger.json` are accepted and dropped on the next save. The page also has **Generate key** (two clicks to confirm), which asks the server for a new key through `generateKey`.

## Invariants

- Status and activity never contain the API key or raw log lines (`TestPipeline_NeverPutsKeyOrRawLinesInActivity`, `TestApp_ActivityIsBoundedAndNeverHoldsTheKey`).
- Memory is bounded: channels of 1024, queue of 5 MiB, 50 activity lines, bounded tracker and detector maps, `pending` kills capped at `MaxKills*4`.
- A ping is validated before it is queued; an invalid one is skipped and reported without content.
- Ping order is preserved, with oldest sent first.
- The page has no external URLs, no `innerHTML`, no `eval` (`web_test.go`).

## Gotchas

- The tracker is not concurrency-safe: only the `batch` goroutine touches it. `Stats` uses atomics so the UI can read them.
- `Stats.Contacts` is updated only when pings are produced, and counts contacts, not unique players.
- `Pipeline.setState` ignores a repeat of the same state with no reason, so `OnState` does not fire on every success.
- Backoff only starts when a retryable error occurs. A new ping arriving during the wait does not trigger an early send (`retryAt` check), but the timer will.
- `Pipeline.parse` calls `ParseLine(line, nil)`, so timestamps without an offset use the machine's local zone.
- In `Start`, a failed `Check` for any reason other than auth still starts the run; the error state appears later when the first upload fails.
- `crimson --selftest` never calls `Start`, so Scout does not auto-start uploading during a self-test.
- `a.Stop()` after `w.Run()` may wait up to 5 s at exit.
- `window`, `page`, `selftest`, `settings`, `config`, `apiclient`, `secret` live under `internal/` and are outside this review.

## Tests

`go test ./logger/...`

- `pipeline`: `TestPipeline_EndToEnd_LinesBecomeOnePing`, retry with the same batch id, key rejection, refused ping dropped, stop flushes pending, no secrets in activity; batcher splitting, unique ids, deterministic order, ruleset (fixed and auto, RP-PvP), kills with charts; queue FIFO and persistence, bound, oversized entry, corrupt or foreign files, permissions.
- `app`: state machine, refusal paths, server down is not fatal, bounded activity, bindings, discovery per OS, auto-start never blocks.
- `web`: every `$("id")` exists in HTML, every bound function is called by the page, and the page has no external URLs or `innerHTML`.
