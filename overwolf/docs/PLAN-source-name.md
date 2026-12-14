# Plan 4: remove the "Source name" setting; derive it from the combat log

## Goal
Users no longer type a source name. Scout derives one from the log and keeps sending it in `ping.source`, so the API, database and older clients keep working. Applies to the Go Scout (`logger`), the Overwolf Scout, and the config schema.

## Findings in the repo
- `source` is validated (`[A-Za-z0-9_.-]{1,32}`) in `domain.ValidatePing` and the config (`config/schema.go`: `SourceName`, default `"my-pc"`), shown in the Scout settings page (`source_name` in `logger/web`), and **only logged** by the server (`apiserver/ingest.go`: it never influences a decision). So deriving it is low risk.
- The log owner is already identifiable: the unit whose flags have the "mine" bit (`isMine`, flags & 0x1), with a raw name like `Ann-Realm-PvP-US`.

## Derivation rule
```
sourceFrom(owner raw name, realm suffix):
  name   = display(owner)                    # "Ann", spaces for dashes
  realm  = first token of the realm suffix   # "Realm" from "-Realm-PvP-US"
  s      = sanitize(name + "-" + realm)      # NFD-fold accents, replace anything outside [A-Za-z0-9_.-] with "_", collapse "_", trim
  return truncate(s, 32) or fallback
fallback (owner not seen yet): "scout-" + first 6 hex of SHA-256(install id)   # install id = random UUID saved once in shell.json
```
- Re-evaluated at every flush; the owner is known after the first line that carries the mine flag (usually within seconds). Until then pings use the fallback; if no owner is ever seen the fallback stays.
- If the owner changes (character switch), the new name is used from the next ping; the batch id and retry rules are untouched (a queued ping keeps the source it was built with).
- Never send the raw log name or GUID as source; no path, machine name or user name is used (privacy).

## Changes
1. **Go**: `internal/logparse/tracker` exposes `Owner()` (raw name of the mine-flag unit); `pipeline.Batcher` takes `SourceFunc func() string` instead of a fixed `Source`; `domain.SanitizeSource(name, realm)` with table tests; `config`: stop requiring `source_name` (strict decode must still **accept** old files that contain it, ignore it, and drop it on the next save; bump `configVersion` only if the loader cannot tolerate this); remove the field from `logger/web` (`index.html`, `app.js` `EXTRA`), `app.go` bindings, `internal/ui/settings` and docs (`INSTALL.md`, `logger/README.md`, `PLAN.md` section on config).
2. **Overwolf**: `Batcher` option `source: () => string`; remove `sourceName` from `ScoutSettings`, its validation and the form field; add `installId` to shell settings; `Tracker.owner`.
3. **Server**: no change. `source` stays required on the wire for old clients (still 1-32 chars); optional later (see Compatibility).

## Compatibility
Old clients keep sending their own `source`; new clients send derived ones; nothing breaks. After one release where all first-party clients are derived, a follow-up may make `source` optional in `ValidatePing` (empty allowed, stored as `""`). Not part of this plan.

## Tests first
Sanitizer table (accents, spaces, apostrophes, emoji, CJK, empty, 40-char names, `.`/`..`); owner detection (mine flag, character switch, pets never owner); fallback is stable across restarts and differs per install; ping built before the owner is known uses fallback and passes `ValidatePing`; queued ping keeps its original source after a switch; old config with `source_name` loads and saves without it; UI test: the field is gone and `every $("id") exists` guards still pass; golden for `roundtrip.golden`; derived value never contains the API key or a path.

## Risks
Character name becomes visible to whoever reads server logs: it is already uploaded as contact data, but state it in `INSTALL.md`. Two characters on one machine alternate sources: harmless since the server does not use it.
