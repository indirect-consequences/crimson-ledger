# internal/archtest

Tests only (no non-test code). Enforces architecture rules and CI-config guardrails.

## What it checks
- `arch_test.go`
  - `TestImportRules`: runs `go list -deps` per rule and fails if a package pulls in a forbidden one. Rules: `api/...` stays headless (no ui, logparse, viewer, logger); `internal/domain` is bottom layer (no store, apiserver, ui); `viewer/...` and `logger/...` talk to the API only; `internal/ui` is presentation only.
  - `TestTestkitIsImportedOnlyFromTests`: `go list -deps` of `api/...`, `viewer/...`, `logger/...` must not include `internal/testkit`.
  - `TestOneDesktopExecutable`: among `main` packages only `shell/cmd/crimson` may depend on `internal/ui/window`; it must use the window, `shell` and both app adapters; `internal/ui/launcher` must not exist (M5: one executable, in-process preflight). The shipping-code list of the testkit check also covers `shell/boot` and `shell/cmd/crimson`.
- `ci_test.go` (uses `gopkg.in/yaml.v3`): `TestCI_MacOSOnlyOnTags` (build-macos needs a tags filter and ignores branches) and `TestCI_ReleaseIsProtected` (app-release uses the `app-release` context, tags only, requires build-linux/windows/macos).

## Boundaries
Nothing imports it. It shells out to the `go` tool, so it needs `go` on PATH and a module-aware working directory.

## Gotchas
- **Bug: `ciConfig` reads `../../../.circleci/config.yml`.** From `internal/archtest` that resolves to the directory above the repo root, not `<repo>/.circleci/config.yml`. In this checkout the file is missing there, so both CI tests silently SKIP and never run. The correct path is `../../.circleci/config.yml`. (Not changed: the task was docs only.)
- A rule whose pattern matches no packages is skipped, not passed, so a typo in a package path hides a rule. A skip also hides real `go list` failures (the error text is logged, not failed).
- Rules are prefix matches (`bad` or `bad/...`). `internal/awswire`, `config`, `secret` have no rules. `internal/domain` is checked only against the three listed packages, not "stdlib only".
- Slow: each rule spawns `go list -deps`.
- The Docker build context excludes `.circleci`, so the CI tests are designed to skip there.

## Tests
This package is the tests. Run: `go test ./internal/archtest/ -v` and check for SKIP lines.
