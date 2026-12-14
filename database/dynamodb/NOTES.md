# DynamoDB notes

Complements `README.md` (key table, capacity) in this directory. Code: `internal/store/dynamostore`.

## Files

* `table.json` is a `CreateTableInput` as JSON: table `crimson-ledger`, `PROVISIONED`, 15 RCU/15 WCU, keys `PK`/`SK` (S), GSI `GSI1` (`GSI1PK`/`GSI1SK`, projection ALL, 10/10). The integration tests decode it directly into `dynamodb.CreateTableInput` and override `TableName`.
* TTL is not part of `table.json`: enable it on attribute `ttl` separately (`UpdateTimeToLive`); without it fixes, kills and batch markers never expire.

## Invariants

* All keys are built in `internal/store/dynamostore/keys.go`; the README table is checked against it by `TestKeyFormats_AreDocumentedInReadme`, so edit both together.
* Times padded to 13 digits, map ids to 6, so lexicographic order is numeric order (negative values are clamped to 0).
* No `Scan` anywhere (`TestSource_NeverCallsScan`). Lists use GSI1: contacts by ruleset (`R#<rs>` / last_seen) and API keys (`KEYS` / created#id).
* Contact GSI1 sort key is rewritten on every newer ping; sweeps read the index in descending order, capped at 2000 items.
* Batch marker is written last; Version is bumped before the marker, so a crash between them can bump the version twice for one logical ping (harmless for ETags).

## Gotchas

* Hot partitions: all contacts of a ruleset share one GSI1 partition; word index partitions are keyed by the first 2 runes of a word, so common prefixes concentrate.
* Bounty totals (`B#<rs>`) never decrease; kill items expire after 24 h from the kill time (`ttl = t/1000 + 86400`), a kill older than 24 h is already expired on write.
* TTL deletion is lazy (up to ~48 h) so reads may still return expired fixes; DynamoDB Local does not run TTL at all.
* Reads of `Version`, batch markers and key records are strongly consistent; GSI reads are eventually consistent.
* Throttling (`ProvisionedThroughputExceeded`, `ThrottlingException`, `RequestLimitExceeded`) becomes `store.ErrUnavailable`; unprocessed batch items are retried 5 times with backoff.
* Free tier is 25 WCU/25 RCU total across table and indexes; every contact write is 2 WCU (item plus GSI).
