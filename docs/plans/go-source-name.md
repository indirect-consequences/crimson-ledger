# Go plan G1: remove "Source name"; derive it from the combat log

Status: executing. Scope: `internal/domain`, `internal/logparse/tracker`, `logger/internal/{pipeline,app}`, `logger/web`, `internal/config`, docs.

## Facts
- `source` is validated (`[A-Za-z0-9_.-]{1,32}`) and only logged by the server (`apiserver/ingest.go`), never used for a decision. Config has `source_name` (default `my-pc`, strict decode), a Settings field in `logger/web`, and `Batcher.Options.Source`.
- The log owner is the unit with the "mine" flag (`parser.IsMine`).

## Design
```
domain.SanitizeSource(s):  NFD-fold accents; runs of chars outside [A-Za-z0-9_.-] -> "_"; trim [_.-] at both ends; cut to 32 runes
domain.DeriveSource(ownerRaw, realmSuffix, installID):
    if ownerRaw != "": name = first token of ownerRaw minus realmSuffix; realm = first token of realmSuffix
                       s = SanitizeSource(name[-realm]); if s != "" return s
    return "scout-" + first 6 hex of installID
```
- `tracker.Tracker.Owner()` returns the raw name of the mine-flag unit. `Batcher` takes `SourceFunc func() string`; a ping keeps the source it was built with (queued retries unchanged).
- Fallback seed: the non-secret id part of the API key (`clk_i_<id>_...`), so the label is stable across restarts with nothing new to store (changed from the first draft, which stored an install id in `shell.json`). No path, machine or user name is ever used.
- Config: `source_name` is still **accepted** (old files must load) but ignored and dropped on the next save; removed from the form, bindings (`extra`), defaults, docs.
- Wire unchanged: old clients keep sending their own value.

## Tests first
Sanitizer table (accents, spaces, apostrophes, CJK -> "", dots, 40 chars); derive (owner, owner+realm, unseen owner -> stable fallback); owner detection; batcher uses derived value and passes `ValidatePing`; old config with `source_name` loads and re-saves without it; page test: field gone, every `$("id")` still exists; docs updated.
