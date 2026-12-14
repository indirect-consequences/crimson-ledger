# Plan 5: record the player's layer, store it, and filter by it in the viewer

## Goal
Derive the **layer** the scout's player is in from the combat log, upload it, store it with every contact fix and kill, and let the viewer filter by layer: a visible dropdown of every layer seen, with the top field also accepting typed text to search all observed layers. Applies to the database, API, Go Scout/Ledger and the Overwolf apps.

## What a layer is in the log
Creature and vehicle GUIDs are `Creature-0-<serverId>-<mapId>-<zoneUid>-<npcId>-<spawnUid>` (the repo fixture `Creature-0-6835-0-11-1397-0001738601` has serverId 6835, zoneUid 11). `zoneUid` (5th number) differs between layered copies of the same zone, so it identifies a layer within a zone; player GUIDs carry no layer. Therefore:
```
layerOf(event):  for each unit in [src, dst] that is Creature/Vehicle (not Pet, not Player):
                   return {serverId, zoneUid}
playerLayer = most recent layerOf() from an event where the scout's own unit took part
              (src or dst has the mine flag) or whose advanced block is at the scout's map, within 30 s
```
- Layer **key** (stable, wire form): `"<serverId>-<zoneUid>"`. Layer **label** shown to humans: `Layer N`, numbered per `(ruleset, serverId)` in order first observed by the server (N never changes once assigned). Both are stored; the key is the identity.
- Confidence rules: ignore creatures far from the player (use the info block map id; ignore if the map differs), ignore GUIDs seen less than 2 times within 5 s (guards against a stray summoned or transferred unit), and keep the last layer until a different one is confirmed twice. Capital-city/instance GUIDs (instance maps) are reported as layer `""` (none).
- Other players' layers: a contact inherits the scout's layer only when it appears with an approximate fix next to the scout; exact-fix contacts from their own adv block still carry no layer, so the scout's layer is attached to **fixes** (the observation), not to the player.
- **To verify with real logs before building** (first milestone): that `zoneUid` really changes on layer hop in the target game version (the repo fixture is from a "forever" client), and how often the value flaps near zone borders.

## Wire change (backward compatible)
`Fix` and `Kill` gain optional `layer` (string, `^[0-9]+-[0-9]+$`, absent = unknown). `Ping` gains optional `layer` for the scout's current layer to keep payloads small, copied onto each fix/kill by the server when they lack their own. `ValidatePing` accepts absence, rejects malformed values. New read data: `SweepContact.layer`, `GET /v1/layers?ruleset=&zone=` returning `[{key,label,firstSeen,lastSeen,contacts}]`, and a `layer` filter on `GET /v1/sweep`, `/v1/players` and `/v1/bounty`. Old viewers ignore unknown fields; old scouts simply send no layer.

## Database
- Table `layer`: key `(ruleset, serverId, zoneUid)` -> `label` (monotonic counter per `(ruleset, serverId)` allocated with a conditional write so two concurrent pings cannot take the same number), `firstSeen`, `lastSeen`.
- `fix` and `kill` rows get a nullable `layer` column/attribute. DynamoDB: attribute on the existing items (schemaless), and a sweep GSI sort key stays unchanged; layer filtering is applied after the capped read for sweeps (2000 items) and noted as such. SQLite/local: migration `ALTER TABLE ... ADD COLUMN layer TEXT` + index `(ruleset, layer, lastSeen)`; migration is idempotent and runs on open.
- `Sweep` rewrites the contact's GSI sort key only on newer pings as today; the contact row keeps `layer` of its latest fix.
- Retention follows fixes (30 days); `layer` rows are small and never pruned automatically.

## Scout
`tracker`/new `internal/logparse/layers` detector (`Apply(ev) (key string, changed bool)`) feeds `Batcher`, which stamps `ping.layer` and each new fix/kill. Overwolf: `src/core/layers.ts` with the same API and the same fixtures. Scout status shows "Layer 2 (11)" read-only; no setting.

## Viewer UI
- A visible **Layer** combo box in the Ledger toolbar: closed state always shows the current selection ("All layers" by default); the list shows every layer seen (`Layer 1 ... Layer N`, count of contacts, most recent first) loaded from `/v1/layers` for the shown map and refreshed with the sweep.
- The **top field** (the existing search box) searches **all observed layers** as well as players: typing `3`, `layer 3` or `11` matches layer labels and zone uids, and the dropdown narrows to matches; Enter selects the first match; a player-name search still works and, when a result lives in another layer, shows its layer and one-click switches to it.
- ARIA: implemented as an editable combobox (`role="combobox"`, `aria-expanded`, `aria-activedescendant`, listbox options), keyboard Up/Down/Enter/Esc; selection persists in `viewer.json` / Overwolf settings (`layer`), validated against known keys, falling back to "All layers".
- Contacts and trails on the radar are filtered to the selected layer; "All layers" shows everything with the layer in the tooltip.

## Tests first
Detector: layer from NPC GUID, ignores player/pet GUIDs, ignores other-map creatures, needs two sightings, keeps layer through flapping, clears in instances, handles vehicles. Validation: absent ok, malformed rejected, long rejected. Store (both backends, shared `storetest` suite): fix and kill keep layer; label allocation is monotonic and race-free (concurrent test); idempotent re-apply of a batch; migration on an existing DB keeps old rows with null layer; sweep/players/bounty layer filters; `/v1/layers` counts. API: ETag changes when a layer is added; old clients' pings still accepted. Viewer: dropdown lists every seen layer, typing filters labels and uids, Enter picks the first match, player search shows other-layer hint, unknown saved layer falls back, keyboard and ARIA, no `innerHTML`. Go and TS detectors pass the same fixture file.

## Milestones
M0 collect real logs and confirm the zoneUid behaviour (go/no-go); M1 detector + tests in Go and TS; M2 wire/domain/validation + store migration + API read endpoints; M3 Scout stamping; M4 viewer dropdown and search; M5 docs (`PLAN.md` contract section, READMEs), release notes about the migration.

## Risks
Layer detection is heuristic and game-version specific; mislabels would split or merge layers. Mitigate with the confirm-twice rule, an "unknown" state, and a server-side kill switch. Layers multiply sweep cardinality, so the 2000-item cap may hide contacts when filtering after the read; if that bites, add a GSI keyed by `(ruleset, layer)`. Labels are per server and can differ between scouts only if two scouts report different `serverId`s for the same realm.
