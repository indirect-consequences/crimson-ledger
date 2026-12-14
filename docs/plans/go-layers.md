# Go plan G2: record and filter by the player's layer

Status: done for detector, wire, SQLite store, API (`/v1/layers`, `layer` sweep filter), apiclient, viewer dropdown and search. Not done: DynamoDB (`Layers` returns an empty list, the filter is ignored), the layer filter on `/v1/players` and `/v1/bounty`, and the M0 check against a real log. The viewer filters contacts by layer on the page (the sweep still returns all layers). Scope: `internal/domain`, `internal/logparse/layers` (new), `logger/internal/pipeline`, `internal/store/{sqlitestore,dynamostore,storetest}`, `internal/apiserver`, `internal/apiclient`, `viewer/{internal,web}`.

## Layer in the log
`Creature-0-<serverId>-<instanceId>-<zoneUid>-<npcId>-<spawnUid>`: instanceId is 0 in the open world and `zoneUid` differs between layered copies of a zone. Layer key = `"<serverId>-<zoneUid>"`; instances give `""`. Detector: an event that involves the log owner (mine flag) and a creature/vehicle sets a candidate; the same candidate seen twice within 5 s becomes the layer. **Verify against a real log before relying on it** (M0).

## Wire (backward compatible)
Optional `layer` on `Ping`, `Fix`, `Kill` (`^\d{1,10}-\d{1,10}$`); the server copies `ping.layer` onto fixes/kills lacking one. Reads: `SweepContact.layer`, `GET /v1/layers?ruleset=` -> `{layers:[{key,label,contacts,firstSeen,lastSeen}]}`, `layer` filter on sweep, players, bounty.

## Storage
- SQLite: `ALTER TABLE` idempotent migration adds nullable `layer` to fixes, kills, contacts; table `layers(ruleset, key, label_no, first_seen, last_seen)` with `label_no` allocated per ruleset+serverId in one transaction (monotonic). Index `(ruleset, layer, last_seen)`.
- DynamoDB: `layer` attribute on contact/fix/kill items; layer rows `PK=LAYER#<rs>`, `SK=<key>` with an atomic counter item for numbering (conditional update). Layer filter on sweep applied after the capped read (documented).
- Shared `storetest` rules: layer round trip, filters, monotonic labels, idempotent re-apply, old rows (null layer) unaffected.

## Scout
`layers.Detector` fed from `Batcher.Apply`; stamps `ping.layer`, each new fix and kill. Status shows the current layer.

## Viewer
Toolbar **Layer** dropdown listing every layer seen ("Layer N (count)"), plus the top search field narrows the list when it looks like a layer query (`3`, `layer 3`, `11`, `6835-11`), Enter selects the first match; filtering applies to radar and list; selection persisted in `viewer.json` (`layer`, validated). New bindings `ledger.getLayers`.

## Tests first
Detector table (creature/instance/player/pet GUIDs, two-sighting rule, flap, window); validation; both stores through `storetest`; migration on a DB created by the previous schema; API ETag + filter + `/v1/layers`; apiclient; page tests (dropdown options, search narrowing, Enter, persisted fallback, no `innerHTML`).
