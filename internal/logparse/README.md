# internal/logparse

Turns the World of Warcraft advanced combat log (`WoWCombatLog*.txt`) into the data the scout uploads: player **contacts** (with map-percent position fixes), **charts** (map rectangles) and PvP **kills**. It is the log-reading half of the scout; the orchestration lives in `logger/internal/pipeline` (see `logger/README.md`).

`doc.go` is only a package stub. All work is in the subpackages.

## Pipeline

```
file on disk --tailer.Follower--> line --parser.ParseLine--> parser.Event
                                                              |
                         +------------------------------------+---------------+
                         v                                                    v
                tracker.Tracker (contacts, fixes, charts)            kills.Detector (domain.Kill)
                         |  Flush(now)                                        |  Apply(ev)
                         +---------------> logger/internal/pipeline.Batcher <-+
                                           (cuts domain.Ping, detects ruleset)
```

## Subpackages

| Package | File | Role |
|---|---|---|
| `clock` | `clock/clock.go` | `Clock` interface; `Real`, and a mutex-guarded `Fake` (`Advance`, `Set`) for tests. |
| `parser` | `parser/parser.go` | `ParseLine(line, loc) (Event, error)`; `Event`, `Unit`, `Info`, `MapBounds`; timestamp and CSV helpers. |
| `parser` | `parser/units.go` | `KindOf` (GUID prefix), `ReactionOf`/`IsMine` (unit flags), `Namer` (realm-suffix detection and display names). |
| `tailer` | `tailer/tailer.go` | `LogSource` interface, `Follower` (follows newest file), `Newest`, `Options`. |
| `tracker` | `tracker/tracker.go`, `sort.go` | `Tracker.Apply/Flush/Charts/Realm`; per-player state; world-to-percent conversion. |
| `kills` | `kills/kills.go` | `Detector.Apply(ev) (domain.Kill, bool)`. |
| `ruleset` | `ruleset/ruleset.go` | The four realm types (`normal`, `pvp`, `rp`, `rppvp`); `Parse`, `Detect`, `DetectFromRawName`. |

## Log line layout (parser)

`M/D/YYYY HH:MM:SS.mmm[+-H[:MM]]  EVENT,f1,f2,...` (two spaces after the timestamp).

- Fields: `f[0]` event, `f[1..4]` source guid/name/flags/raidflags, `f[5..8]` destination, then the event prefix params (`prefixLen`: SWING_ 0, ENVIRONMENTAL_ 1, SPELL_/RANGE_/DAMAGE_SHIELD/DAMAGE_SPLIT 3), then a 19-field advanced block (`advLen`), then suffix params (amount first).
- The advanced block describes the "info unit", which can be the source or the destination: guid, owner, hp, maxhp, ..., X(14), Y(15), uiMapID(16), facing(17), level(18). Stored in `Info`.
- Unknown prefix length (`prefixLen == -1`): `scanInfo` slides over the fields looking for a block with a valid position. No amount is read in that case.
- Special records: `COMBAT_LOG_VERSION` (sets `AdvancedEnabled`), `ZONE_CHANGE` (`Zone` = f[2]), `MAP_CHANGE` (`Map`, normalised so X0<X1, Y0<Y1; nil if short or non-numeric).
- Timestamps with an offset become UTC exactly; without one they are interpreted in `loc` (nil = `time.Local`), then converted to UTC. Fractions are truncated to 9 digits. A leap second (60) passes.
- `splitCSV` honours `"` quoting with `""` escapes. Garbage after a closing quote or an unterminated quote returns `ErrBadLine` (wrapped).
- GUID `0000000000000000`, `nil` or empty becomes `""`; name `nil` becomes `""`.

## Tailer behaviour

- `Follower.Poll` runs once per `Poll` interval (default 500 ms): find newest matching file by mtime (ties: larger name), drain the current one, switch if another is newer.
- First file only: if larger than `TailBytes` (8 MiB) and not `FromStart`, start at `size - TailBytes` with `skip` set (discard to first newline) and `replayEnd` set. On the first drain, `replayContext` scans bytes `[0, replayEnd)` and delivers only `ZONE_CHANGE` / `MAP_CHANGE` lines, so map rectangles are known even when the map was entered before the tail window.
- Files followed before are resumed from `seen[path]` (no duplicate lines when switching back). Truncation (`size < offset`) restarts at 0 and drops the partial line. A vanished file or missing directory is tolerated and reported via `OnError` only.
- Only complete lines are delivered; the unfinished tail stays in `pending`. `\r` is trimmed.
- `Current()` is published through an `atomic.Value` before lines are delivered.
- Multi-log design: one `Follower` per folder, each with its own ID.

## Tracker

- Only `Player-` GUIDs get a record (`touch`). Reaction comes from flags (`ReactionOf`: 0x11 friendly, 0x40 hostile, 0x20 neutral); `IsMine` (0x1) identifies the log owner (`meGUID`).
- `applyInfo`: the info block's position becomes an exact `domain.Fix` for that unit, only if the map is known (from `MAP_CHANGE`) and the point is within `mapMargin` (5%) of the rectangle. Conversion: `px = (Y1-y)/(Y1-Y0)*100`, `py = (X1-x)/(X1-X0)*100`, clamped to 0..100 and rounded to 2 decimals (X is north, Y is west).
- `applyApprox`: other players named on an event inherit "my" last fix as `FixApprox` if it is under 120 s old, unless they had an exact fix newer than 30 s.
- `Flush(now)` returns contacts that are dirty, have both a fix and a reaction, and have a non-blank display name. It suppresses a contact that moved under 0.2%, kept its reaction and map, and was sent under 30 s ago. Output is sorted by GUID.
- `Charts(ids)` returns the whole 0..100 square per map id (the server accepts only 0..100) named by the map name, falling back to the last zone, then "Unknown"; names truncated to `domain.MaxZoneRunes`.
- Memory: over 4096 units, units unseen for 15 min are dropped (never "me"), then the oldest.

## Kill detector

- Credit goes to a player, or to a pet/guardian/totem's owner. Ownership is learned from `Info.Owner` and from `SPELL_SUMMON` by a player.
- `PARTY_KILL` and `SPELL_INSTAKILL` name the killer. `UNIT_DIED` of a player credits the last player damage within 5 s. `Unconscious` (feign death) is not a death.
- UNIT_DIED, PARTY_KILL and SPELL_INSTAKILL for one victim within 3 s are one kill. A kill is emitted only when a map id is known (`mapID > 0`, taken from any event with a position) and killer is not the victim.
- All three maps are cleared wholesale at 4096 entries (a lost hit only loses one attribution).

## Namer

`Namer` removes the shared realm suffix (`-PvP-US`) from raw names. Configured suffix locks detection. Otherwise after 6 distinct names it takes the longest shared trailing token run (always leaving at least one token), locks, and frees its buffers. `Display` then trims it and replaces `-` with spaces.

## Invariants

- `Event.Time` is always UTC.
- `Tracker`, `Detector`, `Namer` and `Follower` internals are not goroutine-safe; one pipeline stage owns each. `Follower.Current()` and `clock.Fake` are the exceptions.
- Contacts leaving `Flush` pass `domain` validation (`TestFlush_ResultsPassValidation`); fixes are always in 0..100.
- Every in-memory map is bounded.
- No contact without a known map, a reaction and a name.

## Gotchas

- `ParseLine` returns an error only for timestamp/CSV problems. Short or malformed combat records yield an `Event` with empty units and no `Info`, not an error.
- `COMBAT_LOG_VERSION` and `MAP_CHANGE` are matched by exact `Type`; replay in the tailer matches with a substring (`  MAP_CHANGE,`) so a stray quote-contained match could replay an unrelated line (harmless; the parser re-checks).
- `Tracker.Flush` clears `dirty` even for a suppressed contact; the unit is re-sent only after a later change.
- `ruleset` doc refers to a `dataset` package that is not in this tree.
- The map rectangle comes only from `MAP_CHANGE`; positions on unseen maps are silently ignored. Instances can reuse ids, hence the margin check.
- `Newest` uses mtime only. A clock-skewed copy of an old log could be chosen.

## Tests

`go test ./internal/logparse/...`. Table tests for parser (`TestParseLineTable`, bad coordinates, feign death), namer and suffix, tracker flush rules, kills (pet credit, duplicates, bounded memory), and tailer with real temp files (partial lines, rotation, truncation, resume without duplicates, replay of zone/map context). `clock.Fake` makes time deterministic.
