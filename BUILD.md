# Build, release and CI

Go module `crimsonledger`. Three shipped executables (plus the two Lambda bootstraps):

| Binary | Source | cgo | Notes |
|---|---|---|---|
| `crimson` (`crimson.exe`) | `shell/cmd/crimson` | Linux, macOS: yes; Windows: no (`-tags webview` everywhere) | the desktop app: one window, left app bar, Scout (default) and Ledger modules (`logger/module`, `viewer/module`), in-process preflight, `--selftest`. Native WebView: WebKitGTK, WebView2 (pure-Go binding, `-H=windowsgui`), WKWebView |
| `crimson-api` | `api/cmd/crimson-api` | no | local/Docker host (also `api/cmd/crimson-api-lambda`, `crimson-api-admin` for AWS) |
| `crimson-db` | `database/cmd/crimson-db` | no | DB admin CLI |

Since 1.3.0 there are no `crimson-ledger` / `crimson-scout` launchers and no `lib/*-ui` binaries (docs/plans/merge-apps.md).

All release builds use `-trimpath -ldflags "-s -w -X main.version=<VERSION>"` (`crimson-api` and `shell/cmd/crimson` declare `var version = "dev"`; Go silently ignores `-X` for a variable a `main` does not declare). The version is the single line in `VERSION` (currently `1.3.0`).

## Local development

```sh
make check          # scripts/check.sh: fmt, vet x3 OS, staticcheck, golangci-lint, govulncheck, tests -race, coverage >= 70%, grep guards
make test           # go test -race ./...
make lint           # golangci-lint run ./...
make it-local       # integration suite against throwaway local API   (see tests/README.md)
make abuse-local    # bad-actor suite
scripts/smoke-local.sh
```

`check.sh` needs staticcheck, golangci-lint and govulncheck on PATH at the versions in `scripts/tools.env`. Simplest on any host with Docker: `make docker-check` (or `docker build -f Dockerfile.build --target check .`).

`make build-linux|build-windows|build-macos` are bare `go build -tags webview ./shell/... ./viewer/... ./logger/...` compile checks, not release builds (the Linux one must run inside the build image; macOS on a Mac).

## Docker

- `Dockerfile.api`: multi-stage, static `crimson-api` + `crimson-db` into digest-pinned `distroless/static:nonroot` (< 25 MB, no shell). Runs `serve --listen 0.0.0.0:8443`; `CRIMSON_LEDGER_BEHIND_CONTAINER=1`; HEALTHCHECK is `crimson-api healthcheck`.
- `Dockerfile.build`: stage `tools` (gcc, webkit2gtk-4.1, gtk3, xvfb, zip, shellcheck, python3 + pinned Go tools), `check` (runs `check.sh`), `dist` (runs `build-all.sh $VERSION`), `artifacts` (scratch stage for `--output type=local`).
- `docker-compose.yml`: `api` (hardened: read-only fs, cap_drop ALL, no-new-privileges, user = host uid via `CL_UID/CL_GID`, published on `127.0.0.1:8443` only, data in `${CL_HOME:-~/.crimson-ledger}`); profile `tools`: `keys`, `db`; profile `test`: `dynamodb-local` (digest-pinned), `test`, `check`; profile `build`: `build`, `lambda-package`.

| Make target | Does |
|---|---|
| `make up` / `down` | start / stop hosted API (creates home dir mode 700) |
| `make keys ARGS="create --scope view --label me"` | key management in the container |
| `make docker-test` | unit tests with DynamoDB Local |
| `make docker-check` | audit gate in container |
| `make dist` | Linux + Windows + Lambda into `./dist` |
| `make docker-smoke` | `scripts/docker-smoke.sh` |

Both Dockerfiles must pin the identical Go image digest; `docker-smoke.sh` enforces it. `.dockerignore` excludes `.git dist api/build *.db .it-keys.env scripts/poc *.exe *.test`.

## Release flow

1. Bump `VERSION` (e.g. `1.3.0`, the first single-executable release) and commit to `main`.
2. Tag `v1.3.0` and push the tag. The CI tag must equal `v$(cat VERSION)` exactly, or `app-release` fails (this is why commit 59f85ea set VERSION before the v1.2.0 tag).
3. CircleCI (`.circleci/config.yml`, workflow `app`) runs **only on tags matching `^v\d+\.\d+\.\d+$`**; branch pushes and PRs build nothing.

```
check ──┬─ build-linux ──┐
        ├─ build-windows ┼─ app-release (context: app-release)
        └─ build-macos ──┘
```

| Job | Executor | Steps |
|---|---|---|
| `check` | ubuntu-2404 machine | `docker build --target check` (full audit gate), then `scripts/package-test.sh` |
| `build-linux` | ubuntu-2404 machine | `docker build --target artifacts --build-arg VERSION=... --output dist` (`crimson` cgo against WebKitGTK 4.1, `crimson-api`, `crimson-db`); persists `dist/linux-*`, `dist/lambda`. Note this also builds a Windows cross-build inside `dist/`, but it is not persisted. |
| `build-windows` | `win/default` | installs Go 1.26.11 with SHA-256 check, `scripts\build-windows.ps1` (`crimson.exe`, `crimson-api.exe`, `crimson-db.exe`), `scripts\windows-smoke.ps1` (`crimson.exe --selftest` + ACL check; fails if an old launcher or `lib\` appears), persists `dist/windows-amd64` |
| `build-macos` | macOS m4pro.medium, Xcode 16.4 | installs Go 1.26.11 (checksum pinned), `scripts/build-macos.sh` (universal, ad-hoc signed, `crimson` links only system frameworks), `crimson --selftest` must print `SELFTEST OK`, persists `dist/macos-universal` |
| `app-release` | `cimg/go:1.26` | verifies tag == VERSION; `scripts/package.sh VERSION dist release`; downloads pinned `gh` 2.63.2 (no checksum verification), refuses fork PRs, and **uploads with `--clobber` to an existing release** (keeps hand-written title/notes) or creates one with `--verify-tag`. Needs `GITHUB_TOKEN` in the `app-release` CircleCI context. |

Release assets: per platform `crimson-ledger-<v>-<plat>` (the name is kept so download scripts keep working; it holds only `crimson[.exe]`, `LICENSE`, `INSTALL.md`) and `crimson-api-<v>-<plat>` (api + db) archives for linux-amd64, linux-arm64 (only if a dist dir exists), macos-universal, windows-amd64 (zip); `crimson-ledger-lambda-<v>.zip`; `SHA256SUMS` (and `.sig` if `MINISIGN_KEY` is set, which CI does not currently set).

## Gotchas

- **linux-arm64 is never produced by CI**: `build-all.sh` builds the native arch only and the CI machine is amd64. `package.sh` handles it if present.
- **Ordering**: `build-*` jobs depend on `check` only; a failed build in one OS does not cancel the others, but `app-release` needs all three.
- **Re-running a tag**: re-run the workflow; `--clobber` replaces assets. Deleting a release is not needed.
- **Go version drift**: Docker images use `golang:1.26-bookworm@sha256`, Windows/macOS use 1.26.11 downloaded in-job, release job uses `cimg/go:1.26`. Bump all together. The `go.mod` minimum may be lower; `build-macos.sh` comment says 1.25+.
- **Tool pin churn**: `tools.env` pins govulncheck at v1.1.4 because "latest" required a newer Go; the vuln DB itself is always current, so `check` can start failing with no code change when a new advisory lands.
- **Linux libs**: the `crimson` cgo build needs webkit2gtk 4.1; the 4.0 pkg-config shim is created by `build-all.sh` and `build-linux.sh`.
- **Linux missing libraries (no exit 78 any more)**: up to 1.2 the no-cgo launcher printed a friendly "missing required libraries" message and exited 78. `crimson` is one cgo binary, so without WebKitGTK the system loader refuses it before `main` (glibc: `error while loading shared libraries: libwebkit2gtk-4.1.so.0`, exit 127). Accepted by the owner; `INSTALL.md` documents it and `doc-test.sh` asserts the loader error before the install and `SELFTEST OK` after. Windows (WebView2 detected at run time) and macOS are unaffected.
- **Stale dist**: a `dist/` from a pre-1.3 build may still hold `crimson-ledger`, `crimson-scout` and `lib/`. `package.sh` copies only named files, so they never ship (`package-test.sh` checks this); `build-all.sh` wipes `dist/` anyway.
- **No signing/notarization**: macOS is ad-hoc signed only; Windows unsigned. Users follow `docs/INSTALL.md`.
- **Not in CI**: `scripts/doc-test.sh`, `docker-smoke.sh`, `cost-lint.sh`, `stride-check.sh`, `it-local`, `abuse-local`. Run them by hand before a release.
- `make dist` and `build-all.sh` write to `dist/` and delete it first; `release/` is `package.sh` output (not gitignored by name: check before `git add -A`).
- Windows `make`: the Makefile uses `id -u` and POSIX shell; run it from WSL/Git Bash.

## Zone map assets

`maps/*.png` (zone art, ~78 files plus `maps/index.json` and `maps/world/index.json`) is produced by `extract_maps.py` from a local World of Warcraft (product `wowf`) CASC install, then converted to WebP into `viewer/maps/` by `scripts/maps-to-webp.sh`. Not part of CI.

```sh
py -m pip install pillow
python extract_maps.py --wow "C:\Program Files (x86)\World of Warcraft" [--only "Dun Morogh"] [--no-cdn] [--no-overlays] [--force]
scripts/maps-to-webp.sh 80
```

- Reads the game's CASC store read-only; tiles not stored locally are fetched with HTTP range requests from Blizzard's CDN (6 threads, 3 retries). Zones already finished are skipped unless `--force`.
- Stitches 12 tiles (4x3 of 256 px) cropped to 1002x668 and paints exploration overlays from the game's DB2 tables so zones look revealed; `index.json` records `revealed`.
- `--world` builds a Kalimdor + Eastern Kingdoms composite. **It overwrites `maps/world/World.png` and `index.json`, which are currently hand-prepared and better.** Back them up first or skip it. The continent gap is a hand-chosen approximation.
- Eastern Kingdoms art is taken from the `Azeroth` folder (`CONTINENT_ART_OVERRIDE`) because the `EasternKingdoms` folder is UI chrome in this build.
- Stale references: the script mentions `docs/plans/world-map-notes.md` and `site/js/projection.js`, neither of which exists in this repo; strings still say "Nearby Tracker".
- Extracted images come from game files: personal use, do not redistribute.
- `scripts/maps-to-webp.py` has a wrong source path (see `scripts/README.md`).
