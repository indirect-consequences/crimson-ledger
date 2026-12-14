# scripts/

Build, check, package and smoke-test tooling. Everything is bash (`set -euo pipefail`, runs from the repo root regardless of cwd) except the two `.ps1` files for the Windows CI executor. See `/BUILD.md` for how they chain in CI.

## Audit gate

| Script | What it does |
|---|---|
| `tools.env` | Pinned versions of staticcheck, golangci-lint, govulncheck, gosec. Sourced by `check.sh`; installed by `Dockerfile.build`. |
| `check.sh [pkgs]` | The AUDIT gate: gofmt, `go vet` (host + windows + darwin), staticcheck, golangci-lint, govulncheck, `go test -race` with coverage >= `MIN_COVER` (default 70), then grep guards: no `InsecureSkipVerify` in prod code, no secrets in log/format calls, `ListenAndServe(` only in `api/cmd/crimson-api`, no listening sockets in `viewer`, `logger`, `shell`, `internal/ui` (the desktop app `crimson`). Skips `scripts/poc/`. Fails with an install hint if a tool is missing. |
| `cost-lint.sh [template]` | Fails if the SAM template (`api/deploy/template.yaml`) uses a resource type off the allow-list or a cost trap (VPC, KMS, NAT, REST API Gateway, WAF, PITR, tracing, x86_64...), or lacks `ReservedConcurrentExecutions` or log retention <= 14 days. Not wired into CI or Make. |
| `stride-check.sh` | Every `Xnnn` in `docs/security/threat-model.md` must appear in `tests/` or the named task docs. Prints `note:` for IDs without a Go test. Not wired into CI. |

## Build and package

| Script | What it does |
|---|---|
| `build-all.sh [version]` | Wipes and fills `dist/`: `linux-<native arch>/{crimson,crimson-api,crimson-db}` (`crimson` is cgo, `-tags webview`), `windows-amd64/{crimson,crimson-api,crimson-db}.exe` (cross, `CGO_ENABLED=0`, `crimson.exe` with `-tags webview -H=windowsgui`), `lambda/{public,admin}.zip` (arm64 `bootstrap`), `SHA256SUMS`. Applies the webkit2gtk-4.0 -> 4.1 pkg-config shim. Version is injected with `-X main.version`. No macOS. |
| `build-linux.sh` | Dev build of the desktop app into `dist/crimson` (no version stamp, not the release layout). Same pkg-config shim. |
| `build-lambda.sh` | Builds `api/build/{public,admin}/bootstrap` (linux/arm64, static, `lambda.norpc`); fails if a binary is >= 15 MB. |
| `build-macos.sh [version]` | macOS only. For each of 3 targets (`crimson` with `-tags webview`, `crimson-api`, `crimson-db`) builds arm64 and amd64 with cgo, `lipo` -> `dist/macos-universal`, ad-hoc `codesign`, then asserts `crimson` links only `/System/Library` and `/usr/lib` (ignores otool per-arch header lines). |
| `build-windows.ps1 <version>` | Native Windows build into `dist\windows-amd64` (`crimson.exe`, `crimson-api.exe`, `crimson-db.exe`; same targets as the windows block in `build-all.sh`). Version is mandatory. |
| `package.sh <version> [dist] [out]` | Turns `dist/` into `release/`: `crimson-ledger-<v>-<plat>.{tar.gz,zip}` (name kept for download scripts; holds only `crimson[.exe]`, no `lib/`), `crimson-api-<v>-<plat>` (api+db), `crimson-ledger-lambda-<v>.zip` (zips + template + deploy.sh), each with LICENSE and `docs/INSTALL.md`; deterministic tars (sorted, fixed mtime, uid 0); strips `.git .env *.db poc`; writes `SHA256SUMS` and, if `MINISIGN_KEY` is set, `SHA256SUMS.sig`. Rejects unsafe version strings. Copies only named binaries, so stale pre-1.3 files in `dist/` (`crimson-ledger`, `crimson-scout`, `lib/*-ui`) never ship. Missing platform dirs are silently skipped. |
| `package-test.sh` | Unit test for `package.sh` using a fake dist (with stale pre-1.3 launchers and `lib/` planted): names, checksums, no junk files, desktop archive holds exactly `crimson[.exe]` + `LICENSE` + `INSTALL.md`, api archive holds api + db, bad-version rejection. Needs `zip`/`unzip` (not on a plain Git Bash: run it in a Linux container). Runs in CI `check`. |

## Smoke and bootstrap

| Script | What it does |
|---|---|
| `smoke-local.sh` | Builds `crimson-api`, serves it from a temp home, creates keys, POSTs a ping, checks duplicate, scope enforcement (view key -> 403), sweep, 401 without key, key revoke. |
| `docker-smoke.sh` | Builds `Dockerfile.api`, checks image < 25 MB, runs it hardened (read-only, cap-drop ALL, loopback), ingests, restarts and checks persistence, healthcheck, no shell in image, no `clk_` string in history; also lints Dockerfiles with hadolint if present, validates compose, and checks both Dockerfiles pin the same Go digest. Needs docker, curl, bc, python3. |
| `doc-test.sh [ubuntu\|fedora\|arch]` | Extracts the install command from the `docs/INSTALL.md` table per distro, runs it in a clean container, asserts that before the install `crimson` fails with the system loader error (`error while loading shared libraries` naming a WebKitGTK/GTK library; the pre-1.3 exit-78 message is gone) and that after it `crimson --selftest` prints `SELFTEST OK` under xvfb. Needs `dist/linux-amd64/crimson` (build first). |
| `it-bootstrap.sh`, `abuse-local.sh` | Start throwaway API instances and run `tests/integration` / `tests/abuse`. See `tests/README.md`. |
| `windows-smoke.ps1 <dir>` | On the Windows executor: fails if an old launcher or a `lib` folder is present, runs `crimson.exe --selftest`, expects `SELFTEST OK`, then checks config JSON ACLs do not grant Everyone/Users. |

## Assets and dev helpers

| Script | What it does |
|---|---|
| `maps-to-webp.sh [q]` | `cwebp` maps/*.png -> `viewer/maps/*.webp` (default q80). |
| `maps-to-webp.py [q]` | Same via Pillow. **Bug:** reads `root.parent / "maps"` (one directory above the repo), not `maps/` in the repo, so it finds nothing in a normal checkout. Use the `.sh` version or fix the path. |
| `seed/` | `go run ./scripts/seed` feeds invented Alliance/Horde players and kills into a running API. Key from `CRIMSON_INGEST_KEY` env only; flags `-duration`, `-players`, `-interval`. |
| `poc/t01,t02,t09` | Throwaway proof-of-concept programs (config atomic write/ACL, domain model, DynamoDB calls). Excluded from gofmt/greps in `check.sh`, from archives, and the docker context. `t01` is its own module; `t09` needs DynamoDB Local. |
| `aws-configure-from-rootkey.sh [csv]` | Feeds an AWS `rootkey.csv` into `aws configure` (region us-east-1) via stdin. Handles legacy and console CSV formats. Dev convenience; prefer an IAM user over root keys. |

## Gotchas

- `abuse-local.sh`'s header comment says "Usage: scripts/it-bootstrap.sh"; it is a copy-paste slip, the script itself is correct.
- `doc-test.sh` error text says `make dist`; that target builds via compose and writes `./dist`. `doc-test.sh` is not in CI.
- `check.sh` writes `cover.out` in the repo root (gitignored).
- `build-all.sh` deletes `dist/` first.
- The Linux `crimson` build needs `gcc pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev`; `webview_go` asks for `webkit2gtk-4.0`, so a temp `.pc` copy is created and removed on exit.
- `build-macos.sh` refuses to run off macOS. Windows ldflags `-H=windowsgui` only on `crimson.exe`.
