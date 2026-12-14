# Plan 3: build the zone maps from the player's own WoW files on first launch

Scope: the Overwolf app (Windows) first, with the same behaviour specified for the Go desktop app (Linux, macOS, Windows) so both share one contract. Today the maps are bundled (`viewer/maps`, 11 MB of WebP made by the developer with `extract_maps.py`). This plan moves map creation to the user's machine, so nothing derived from game art ships in the app.

## 1. Behaviour
1. **First launch** (no `maps/index.json` in the config folder, or its `version` is older): the app looks for WoW in the default locations. If found, it builds the maps in the background with a progress bar; Scout and Ledger stay fully usable meanwhile (Ledger shows a plain grid until its zone image exists).
2. **Not found** in any default location: a banner is pinned to the top of the app (above both apps, visible on every tile):

   > World of Warcraft was not found in its default location. Please go to **[Settings > WoW folder]**.

   The bracketed words are the link text, shown without brackets (`<a href="#settings/wow-folder">`, keyboard focusable). Clicking it selects the app that owns the setting, scrolls to the **WoW folder** field and focuses it. Banner is `role="alert"`, has no close button while maps are missing, and disappears by itself when a build succeeds.
3. **Folder set by hand**: saving a path validates it (section 3), then starts the build. A bad path shows an inline error, not the banner.
4. **Re-run**: Settings has "Rebuild maps". Finished zones are skipped unless forced (as `extract_maps.py` does today).

## 2. Where things live
Maps go in the **same folder as the config files**: `<config home>/maps/` next to `viewer.json`, `logger.json`, `shell.json` (Go: `config.Home()`, `~/.crimson-ledger` or `$CRIMSON_LEDGER_HOME`).
```
<config home>/maps/index.json      { version, builtAt, wowPath, gameBuild, zones{key:{name,file,w,h,revealed}} }
<config home>/maps/<Zone>.webp
<config home>/maps/.building       lock/partial marker, removed on success
```
- **Overwolf**: apps cannot write arbitrary disk paths without `FileSystem`, and the app sandbox's own storage is not a user-visible folder. Decision: use `overwolf.io` writes to `%LOCALAPPDATA%\CrimsonLedger\` as the config home for settings and maps (settings move from localStorage to `shell.json`/`viewer.json`/`logger.json` there, readable by the Go app too). Open question R2 below.
- Ledger loads zone images from `maps/` (Go: served via a `data:` URI store as today; Overwolf: `overwolf.io.readBinaryFile` -> Blob URL) and no longer from the bundle. The bundled `viewer/maps` stays as a developer fallback only until M3, then is removed from the release.

## 3. Finding WoW ("default location on any distro")
Candidates, in order; first one that passes validation wins. Registry/`Battle.net` lookups come first on Windows because they are more reliable than guessing.
| OS | Candidates |
|---|---|
| Windows | registry `HKLM\SOFTWARE\WOW6432Node\Blizzard Entertainment\World of Warcraft` `InstallPath`; Battle.net `Agent` product database path; `C:\Program Files (x86)\World of Warcraft`, `C:\Program Files\World of Warcraft`, `D:\Games\World of Warcraft` |
| macOS | `/Applications/World of Warcraft` |
| Linux (native-path under Wine/Proton/Lutris/Bottles) | `~/Games/World of Warcraft`, `~/.wine/drive_c/Program Files (x86)/World of Warcraft`, `~/Games/battlenet/drive_c/Program Files (x86)/World of Warcraft`, `~/.local/share/Steam/steamapps/compatdata/*/pfx/drive_c/...`, `~/.var/app/com.usebottles.bottles/data/bottles/bottles/*/drive_c/...`, `~/.local/share/lutris/runners/wine/*`, plus every path in `$XDG_DATA_DIRS`-relative `Games` |

A folder is valid if it contains `Data/data` (CASC `*.idx`/`data.*`) **and** one product folder (`_retail_`, `_classic_`, `_classic_era_`, `_forever_` = "WoW Forever", used by `extract_maps.py`) with `.flavor.info` or `.build.info` at the root. Validation reads only; it never writes inside the WoW folder.

## 4. Building the maps (pseudocode)
```
buildMaps(wowRoot, home, onProgress, signal):
  product = pickProduct(wowRoot)                  # prefer _forever_/_retail_, configurable
  casc    = CascReader.open(wowRoot/Data)         # read-only, memory-mapped
  index   = readIndex(home/maps/index.json) or {}
  for zone in ZONE_TABLE:                         # same table as extract_maps.py ZONES
      if index.zones[zone.key] && !force: skip
      tiles = [casc.read("Interface/WorldMap/<art>/<art><i>.blp") for i in 1..12]   # missing tiles -> fetch from Blizzard CDN
      overlays = exploration overlays from WorldMapOverlay(+Tile) tables            # reveal the zone
      img = stitch(tiles, 4x3 of 256) -> crop 1002x668 -> paint overlays
      write home/maps/<art>.webp.tmp ; rename -> <art>.webp ; update index (atomic write)
      onProgress(done/total, zone.name)
  write index.version = SCHEMA, builtAt, gameBuild
```
Implementation choices:
- **Go app**: port `extract_maps.py` to a pure-Go package `internal/mapbuild` (CASC reader, BLP decode, DBC/DB2 for overlay tables, WebP encode needs cgo-free encoder or ship PNG). It runs in a goroutine with context cancel, bounded memory (one zone at a time), progress through the shell queue. Keeps the single static-friendly binary; no Python on user machines.
- **Overwolf**: the same code compiled to WebAssembly is heavy. Preferred: a tiny **native helper** is *not* allowed in a plain OPK, so implement CASC/BLP in TypeScript in a Web Worker reading files in chunks with `overwolf.io.readBinaryFile(path, {offset,length})`, encoding with `OffscreenCanvas.convertToBlob({type:"image/webp"})`. Spike first (M0) to prove chunked CASC reads are fast enough; if not, ship maps as a downloadable pack built by the Go tool instead (section 7).
- **CDN fetch** only for tiles the client has not downloaded; request ranges only, user-agent without any personal data, explicit consent line on first run ("some art is fetched from Blizzard's servers"), failure leaves that zone "not revealed" and continues.

## 5. UI
- Top banner component (`app/ui/banner.ts`) mounted above `.shell`, driven by a `MapsState` store: `unknown | building(progress) | ready | wowNotFound | failed(reason)`.
- Settings gets a **WoW folder** field (text + Browse in Go; text only in Overwolf, with "Detect again"). Link target id: `settings/wow-folder`; router selects the owning app, shows its Settings tab, focuses the field.
- Ledger map picker shows zones as they complete; an unbuilt zone shows a labelled grid (no broken image).
- Text via `textContent`; link is a real anchor with `href="#settings/wow-folder"` and a click handler (CSP stays strict).

## 6. Tests first
Unit: candidate list per OS/distro with a fake filesystem; validation accepts each product layout and rejects an empty or partial folder; `index.json` round-trip and version bump; skip-finished/force; atomic write (crash between `.tmp` and rename leaves the old file); banner state machine (not found -> link click -> field focused -> path saved -> building -> ready, banner gone); link is an anchor with the exact label; progress is monotonic; cancel stops within one zone; no writes under the WoW folder (fake FS asserts); CDN failure continues; zone name -> file key matches `maps.Normalize`/`zoneKey`.
Golden: a tiny synthetic CASC + BLP fixture builds a known 2-zone result byte-for-byte (WebP encoder pinned). Contract: Go and TS builders produce the same `index.json` keys.
E2E (manual checklist, needs a real install): default Windows install, Battle.net custom drive, Linux Lutris prefix, no WoW at all (banner + link works).

## 7. Risks and decisions needed
- **R1 Legal/ToS**: reading the user's own game files locally for personal use mirrors `extract_maps.py`; nothing extracted is redistributed, and the CDN fetch uses Blizzard's public CDN. Needs a once-over before Overwolf Store review, which may reject apps that parse game archives.
- **R2 Overwolf file writes**: confirm `overwolf.io.writeFileContents` and writable locations from the docs; if the config folder cannot be shared with the Go app, keep a separate Overwolf-side maps folder (and say so in Settings).
- **R3 CASC changes** per game build: pin tested builds, show "unsupported game build" (state `failed`) rather than crash; keep the fallback bundle for one release.
- **R4 Performance/size**: ~77 zones x 12 tiles; target < 2 min on SSD, < 500 MB peak memory; WebP quality 80 (about 11 MB total).
- **R5 Linux "any distro"**: Flatpak/Snap sandboxes cannot see `~`; document `flatpak override --filesystem=...` and rely on the manual folder field.

## 8. Milestones
M0 spike: read one tile from a real install in TS and in Go; M1 locator + validation + banner + settings link (shippable on its own, the map still comes from the bundle); M2 builder (Go) + index + progress; M3 builder (Overwolf worker) or downloadable pack; M4 remove bundled maps from release, update `BUILD.md`, `INSTALL.md`, CI (drop `maps-to-webp` from packaging; add builder tests to `check`).
