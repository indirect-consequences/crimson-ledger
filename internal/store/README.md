# internal/store

The persistence boundary of Crimson Ledger. The API only talks to the `store.Store` interface; two
implementations exist (SQLite for self-hosting, DynamoDB for the AWS deployment) and one shared contract suite
specifies the behaviour both must have.

| Path | Role |
|---|---|
| `store.go` | `Store` and `KeyStore` interfaces, sentinel errors, limits, query/result types |
| `sqlitestore/` | SQLite implementation (schema owned by `database/migrations`) |
| `dynamostore/` | DynamoDB single-table implementation (table definition in `database/dynamodb`) |
| `storetest/` | Contract suite: 13 rules, run against every implementation |

## Interface (`store.go`)

* `Store`: `ApplyPing`, `Version`, `Sweep`, `SearchPlayers`, `Trail`, `Bounty`, `Charts`, `Keys`, `Prune`, `Close`.
* `KeyStore`: `Put` (ErrConflict on existing id), `Get`/`SetDisabled`/`Touch` (ErrNotFound), `List` (oldest first).
* Errors: `ErrNotFound`, `ErrConflict`, `ErrUnavailable` (throttling/unreachable; callers retry). Wrap with `%w`; branch with `errors.Is`.
* Limits: `DefaultSweepAge` 15 min, `MaxSweepAge` 24 h, `MaxSweepRows`/`MaxTrailRows` 2000, `MaxPlayerRows` 50, `MaxBountyRows` 100, `MinSearchRunes` 2 (shorter search returns nothing, no error).
* Time is epoch milliseconds everywhere (`t`, `LastSeen`, `Since`). `domain.Ruleset` (`normal|pvp|rp|rppvp`) partitions every dataset: the same GUID under two rulesets is two contacts.

## Semantics both stores implement

* **Idempotent ingest.** `ApplyPing` is keyed on `Ping.BatchID`. A repeat returns `Duplicate=true`, `Accepted=false`, writes nothing and does not bump `Version`.
* **Version** is a per-ruleset counter of accepted pings (0 before the first), used for ETags.
* **Out-of-order pings.** A ping whose `LastSeen` is older than the stored one never changes name, position or reaction, but may still lower `first_seen`. A contact with no fixes keeps its previous position. If the normalized name changes, the old search words are replaced.
* **Fixes** are unique on (ruleset, guid, t, mapId); re-sent fixes are ignored.
* **Kills** are unique on (ruleset, t, killer, victim); a repeat is not counted twice in `Bounty`. Ranking: kills desc, newest kill desc, guid asc. Name comes from the contact, else the guid.
* **Charts** (map rectangles): first write wins, so a rogue key cannot move a map. Ordered by map id.
* **Sweep**: contacts with `last_seen >= Now-MaxAge` and a known position, newest first then guid; optional `MapID` / `GUID` filters.
* **Search**: `domain.NormalizeName(q)`, matched as a prefix of any word of the normalized name; the whole normalized query must match starting at a word boundary. Ordered by last_seen desc, guid asc. Fix count included.
* **Trail**: fixes newest first (ties by map id), `Total` and `Maps` ignore the filter; `ErrNotFound` for an unknown guid; `Zone` is empty until a chart for the map is known.
* **Cancelled context** (rule 12): `ApplyPing` returns the ctx error and writes nothing.

## sqlitestore

* `Open(path)` = `database.Open` + `database.Migrate`; `New(db)` wraps an existing handle (the Store then owns/closes it).
* `ApplyPing` (`apply.go`) runs in ONE transaction: `checkBatch` then the steps `upsertContacts`, `insertFixes`, `upsertCharts`, `insertKills`, `bumpVersion`, then `recordBatch`. Duplicates roll back and return early. Inserts use `INSERT OR IGNORE` for idempotence.
* `contacts.go`: `upsertContact` reads old `name,last_seen`; `COALESCE` keeps position when the ping has no fix; `MIN(first_seen, ?)` lowers first_seen; word index (`contact_words`) rebuilt only when the normalized name changes.
* `read.go`: four fixed sweep SQL strings (no string concatenation of user input); search does a range scan `word >= first AND word < first+"\U0010FFFF"` bounded by `maxSearchScan = 500`, then filters the full query in Go and computes fix counts with a correlated subquery; bounty is a `GROUP BY` over `kills` joined to `contacts`; generic `collect[T]` closes rows.
* `prune.go`: deletes fixes, kills and batches older than cutoff in one transaction. Contacts, charts, keys stay.
* `keys.go`: `api_keys` CRUD; `Touch` writes every time (cheap on SQLite).
* `Version` reads `ping_versions`.

## dynamostore

Single table, keys `PK`/`SK`, GSI `GSI1`, TTL attribute `ttl` (epoch seconds). Layout and capacity numbers are documented in `database/dynamodb/README.md` and `NOTES.md`.

* `keys.go` is the ONLY place key formats are built (padded 13-digit times and 6-digit map ids so string order == numeric order; `#` inside words is replaced by `_` so hostile names cannot forge keys).
* `store.go`: the narrow `api` interface (fake-able), `Open` (default AWS config) / `New(client, table)`, `mapError` (throttling codes -> `ErrUnavailable`), `queryAll` (follows `LastEvaluatedKey`), `batchWrite` (25 per call) and `batchGet` (100 per call) with retry of unprocessed items (max 5 tries, 50 ms doubling to 800 ms plus jitter), TTL helper `ttlSeconds`.
* `apply.go`: no transaction across the ping. Order: `batchSeen` (consistent read), `upsertContacts`, `putFixes`, `putWords`, `putCharts`, `applyKills`, `bumpVersion`, then `markBatch` LAST. Every step is idempotent, so a failed ping can be retried; only a fully applied ping is reported duplicate.
* `contacts.go`: conditional `UpdateItem` (`attribute_not_exists(ls) OR ls <= :t`) with `ALL_OLD` return and `ReturnValuesOnConditionCheckFailure` so no extra read is needed; position attributes are only SET if the ping has a fix; `fs = if_not_exists(fs, :fs)` plus `lowerFirstSeen` conditional update; `dropStaleWords` on name change. GSI1 keys (`R#<ruleset>`, padded last_seen) are rewritten with each newer ping.
* `kills.go`: per kill a `TransactWriteItems` (Put kill with `attribute_not_exists(PK)` + `ADD kills` on the bounty row). A cancelled transaction with `ConditionalCheckFailed` means duplicate. `lastKill` is raised by a second conditional write (transactions cannot do max).
* `keystore.go`: keys indexed on GSI1 partition `KEYS` so `List` needs no Scan; `Touch` writes at most once a minute per key (conditional update; failure with an item present is success, without item is `ErrNotFound`).
* `read.go`: `Version` and `Get` use consistent reads; sweep is one GSI1 query (descending, capped) with window/map/position filters applied in memory; single-guid sweep is a `GetItem`; search queries partition `W#<rs>#<first 2 runes>` with `begins_with`, batch-gets contacts, filters in memory, then one `COUNT` query per returned row; trail reads all stored fixes of the guid once; bounty reads up to `MaxBountyKillers = 5000` totals and sorts in memory.
* `Prune` is a no-op (TTL). `Close` is a no-op.

## Backend differences (gotchas)

* Retention: SQLite `Prune` deletes fixes, kills, batches by age; DynamoDB relies on TTL (fixes/kills at event time + 24 h, batch markers at now + 24 h). DynamoDB Local does not run TTL.
* `Bounty` on SQLite is derived from `kills` and shrinks when kills are pruned; on DynamoDB the totals row is permanent (never decremented when kill items expire).
* The CLI maintenance `database.Prune` (see `database/`) removes only fixes and batches, whereas `Store.Prune` on SQLite also removes kills.
* ApplyPing is atomic on SQLite, only idempotent-retryable on DynamoDB (partial state may be visible after a failure, e.g. contact written but version not bumped).
* DynamoDB throttling surfaces as `ErrUnavailable`; the SQLite store never returns it (busy timeout is 5 s in `database.Open`).
* Search on DynamoDB reads at most 500 candidate guids by first word; a one-rune first word only matches whole words (partition key holds a single rune).
* Contacts never expire in either backend; only sweep's time window hides stale ones.
* The first-write-wins rule for charts means a wrong rectangle can only be fixed by editing the data.
* `nameWords`/`words` are duplicated in both packages and must stay in sync with `domain.NormalizeName`.

## Tests

* `storetest.Run(t, newStore, opts...)` runs 13 rules, each with a fresh store and a `FakeClock` (start 2026-11-17 12:00 UTC): duplicate batch, out-of-order ping, fixes/trail filters, kills/bounty, chart first-write, word-prefix search, sweep window, ruleset isolation, version, key round trip, prune, cancelled context, concurrent == serial. `storetest.NoPrune()` skips rule 11 (DynamoDB).
* `sqlitestore`: `TestStore_Contract`, an integrity/foreign-key check after a max-size ping, `BenchmarkApplyPing_Max` (200 contacts x 50 fixes).
* `dynamostore`: `TestStore_Contract` needs DynamoDB Local; it skips unless `DYNAMODB_ENDPOINT` is set (e.g. `http://127.0.0.1:8000`; compose profile `test`). Each test creates a uniquely named table from `database/dynamodb/table.json`. Unit tests with a fake client: batch retry/give-up/25-chunking, throttle mapping, `TestSource_NeverCallsScan`, key-format tests (`TestKeyFormats_AreDocumentedInReadme` ties `keys.go` to `database/dynamodb/README.md`).
* Run: `go test ./internal/store/...`
