# Crimson Ledger

One native desktop app (Linux, Windows, macOS) for World of Warcraft combat logs: a live logging client and a
viewer in one window, talking to an API you can run on your own machine or on AWS.

| Part | What it is |
|---|---|
| `crimson` | the desktop app. A vertical app bar on the left switches between its two apps, which both run all the time: |
| &nbsp;&nbsp;Scout (default) | reads your combat log and uploads it live |
| &nbsp;&nbsp;Ledger | the viewer; reads everything from the API |
| `crimson-api`, `crimson-db` | the API server and its database tools |

Up to 1.2 Scout and Ledger were separate programs (`crimson-scout`, `crimson-ledger`); since 1.3 they are one
executable. Settings files are unchanged.

## 5 minutes

1. Download your system's package from the releases page and [check it](docs/INSTALL.md#1-check-your-download).
2. Start the API: `./crimson-api keys create --scope ingest --label me`, `... --scope view ...`, then `./crimson-api serve`.
3. Start `crimson`. It opens on **Scout**: paste address and ingest key, press **Test connection**, then **Start**.
4. Click the **Ledger** tile in the left bar and paste address and view key.

## Docs

- [INSTALL.md](docs/INSTALL.md): per-system install, required libraries, first run, uninstall
- [OPERATIONS.md](docs/OPERATIONS.md): run the API, deploy to AWS, backups, keys, upgrades, releasing
- [BUILD.md](BUILD.md): binaries, build scripts, release flow and CI
- [PLAN.md](docs/PLAN.md): design and task list; [plans/merge-apps.md](docs/plans/merge-apps.md): the one-app merge

## Build

`make check` (needs Go and the dev tools), `make dist` (Docker: Linux, Windows and Lambda artifacts into `dist/`),
`scripts/build-macos.sh` on a Mac, then `scripts/package.sh <version>`.

## Zone maps

`maps/` holds the source zone PNGs (made with `extract_maps.py` from a game install). `scripts/maps-to-webp.sh` (or `.py`) converts them to the WebP files the viewer bundles in `viewer/maps/`.
