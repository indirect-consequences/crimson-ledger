# Go plan G2: record and filter by the player's layer

Status: done for detector, wire, SQLite store, API (`/v1/layers`, `layer` sweep filter), apiclient, viewer dropdown and search. DynamoDB is done too (`ly` on contact and fix items, `L#<rs>` layer rows numbered by an `LS#<rs>#<server>` counter in one transaction; `Layers().Contacts` is 0 there because the page counts the dots it holds; redeploy the API, only pings uploaded afterwards carry layers). Not done: the layer filter on `/v1/players` and `/v1/bounty`, and the M0 check against a real log. The viewer filters contacts by layer on the page (the sweep still returns all layers). Scope: `internal/domain`, `internal/logparse/layers` (new), `logger/internal/pipeline`, `internal/store/{sqlitestore,dynamostore,storetest}`, `internal/apiserver`, `internal/apiclient`, `viewer/{internal,web}`.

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


## Page rules (after the DynamoDB work)
- A contact with no layer is shown on every layer; each dropdown count is the number of dots that layer shows.
- Tracking exactly one player sets the dropdown to that player's layer (unchanged when they have none); tracking several sets All layers. A manual choice is overridden by the next track or select.
- A layer key a live dot carries that the list lacks triggers one `/v1/layers` refresh per key, at most once a minute.
- A layer key is a (server, zone) fingerprint read from creature GUIDs near the log owner; it is not proven equal to the in-game "Layer N".

## Scout lifetime (zone change and 30 minutes)
- The scout posts under a layer only while it is trusted: `layers.Detector.Layer()` (Go) / `LayerDetector.layer` (Overwolf) is "" after a ZONE_CHANGE to a different zone name, and 30 minutes after the layer was last detected. Pings, fixes and kills cut in that state carry no layer (they show on every layer).
- Seeing the same layer again inside the 30 minutes restarts the time. Once expired the layer is forgotten, so it needs the usual two sightings within 5 s to come back.
- The clock is the newest log event time, not the wall clock (replays with `tail_from_start` stay correct). A repeated ZONE_CHANGE for the same zone (reloads, log header) changes nothing; entering a named sub-zone (e.g. a town hall) does count as a zone change and costs a re-detection.
- Upload success does not matter: a ping is stamped when it is cut, and a queued retry keeps that stamp. Up to 2 s of sightings recorded just before a zone change are cut without a layer.
- Servers: a contact's layer follows its newest fix, and a newer fix with no layer clears it (SQLite `last_layer`, DynamoDB `REMOVE ly`); a ping with no fix changes nothing. Expiry only affects new fixes: a player last seen on a layer 40 minutes ago keeps it until a newer fix arrives. Old scouts never expire their stamp. Redeploy the API for the DynamoDB part.
