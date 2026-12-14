# Go plan G4: build zone maps from the player's WoW files; banner when WoW is not found

Status: M1 done (locator `internal/wowfind`, `wow_dir` setting, banner in the Ledger page with the settings link). The banner lives in the Ledger page, not yet in the shell frame above both apps. Not done: the map builder (M2), progress, and storing maps in the config folder. The CASC/BLP builder (M2) is specified here and not yet implemented. Scope: `internal/wowfind` (new), `internal/config`, `shell`, `viewer`.

## Behaviour
First launch with no `<config home>/maps/index.json`: look for WoW in default locations; found -> build in the background (progress), not found -> a banner above both apps (role=alert): "World of Warcraft was not found in its default location. Please go to Settings > WoW folder." The words "Settings > WoW folder" (the bracketed part of the request, shown without the brackets) are a link: it selects Ledger, opens its settings and focuses the WoW folder field. Maps are stored in the **config folder** (`config.Home()/maps`), next to `viewer.json`.

## Locator (`internal/wowfind`)
`Candidates(goos, home, getenv)`: Windows registry/default dirs (`C:\Program Files (x86)\World of Warcraft`, `C:\Program Files\...`, `D:\Games\...`); macOS `/Applications/World of Warcraft`; Linux `~/Games/World of Warcraft`, Wine (`~/.wine/drive_c/Program Files (x86)/...`), Battle.net/Lutris/Bottles/Steam-compat prefixes (glob). `Validate(dir)`: has `Data/data` and one of `_retail_`, `_classic_`, `_classic_era_`, `_forever_`. Read only.

## Builder (M2, port of `extract_maps.py`)
`internal/mapbuild`: CASC reader, BLP decode, exploration overlays, stitch 4x3 tiles, atomic write of `<zone>.webp|png` + `index.json` into the config folder; progress via the shell queue; cancel by context; CDN fetch only for tiles not on disk, with consent text. Viewer's map store reads the config folder first, bundled maps as fallback.

## Tests first
Candidate lists per OS; Validate matrix; config `wow_dir`; banner state machine and exact text with a real link; link focuses the field; no writes under the WoW folder; index atomic write; builder golden on a synthetic mini-archive.
