# docs/

Project documentation: user-facing guides plus the planning and security record of the rebuild. Nothing here is compiled; `INSTALL.md` is shipped inside every release archive (`scripts/package.sh` copies it) and is parsed by `scripts/doc-test.sh`.

## Layout

| Path | Audience | Content |
|---|---|---|
| `INSTALL.md` | end users | The single `crimson` app (left app bar, Scout default, Ledger), verify checksum, per-OS install (Linux library table, Windows WebView2/SmartScreen, macOS `xattr` quarantine), the Linux loader error when WebKitGTK is missing (no exit 78 since 1.3), `--selftest`, settings files (`logger.json`, `viewer.json`, `shell.json`), API key setup. |
| `OPERATIONS.md` | API hosts | Run `crimson-api` locally or with `make up`, key management, AWS deploy via `deploy.sh` from the lambda bundle, budget alarm, `--destroy`. |
| `PLAN.md` | maintainers | Master plan: goals G1-G5, decisions (section 2), repo layout (3), config in `~/.crimson-ledger` (4), shared API contract (5, source of truth), security baseline (7), cost model (8), required libraries (9), TDD/PoC workflow (10), task index (11), test strategy (12), performance budgets (13), verified facts and open risks (14). Its status paragraph has a 2026-12-13 note for the one-app merge; the rest (dated 2026-11-17) is stale relative to the repo, so trust the task files' follow-ups. |
| `tasks/T00..T21-*.md` | implementers | One self-contained brief per task (scaffold, config, domain, SQLite, store, auth, ingest, read endpoints, local host, DynamoDB, AWS deploy, api client, UI shell, logger, viewer, docker, packaging/CI, component test plans, integration suite, bad-actor suite, security review, performance/cost). Each lists inputs, outputs, PoCs and "Follow-ups" (F<task>-<n>) that track what is still open. |
| `plans/` | maintainers | Focused change plans: `keyfield-alt-tab.md` (shared `keyfield.js` input behaviour), `viewer-parity-and-appearance.md` (port from `radar-live`, appearance settings; P0-P4, P6 built, not yet seen in a real window), `merge-apps.md` (Scout + Ledger merged into the one `crimson` executable; M0-M4 and M6 done, M5 wiring alongside, M7 real-window check open). |
| `security/threat-model.md` | reviewers | STRIDE-style data flow and trust boundaries; draft, not yet reviewed by a non-author. Cells marked `GAP` lack a passing test. Cites test IDs `Xnnn`. |
| `security/findings.md` | reviewers | Results of the T19 suite. Only open item: F-X106 (key-id timing, accepted). |

## Keeping docs and code in sync

- `scripts/stride-check.sh` fails if the threat model cites an `Xnnn` that appears nowhere in `tests/` or the T12/T14/T18 docs.
- `scripts/doc-test.sh` greps the INSTALL.md table by row prefix (`| Debian, Ubuntu |`, `| Fedora |`, `| Arch |`) and extracts the backticked `sudo ...` command. Changing the table's wording or backtick structure breaks it. It also asserts what INSTALL.md says about missing libraries: the system loader error (`error while loading shared libraries`) before the install, `SELFTEST OK` after.
- Release notes text in CI points users at `INSTALL.md` inside each archive.

## Gotchas

- `extract_maps.py` (repo root) references `docs/plans/world-map-notes.md`; that file does not exist in the repo.
- `PLAN.md` still says the repo layout was `App/` before reduction, and some docs/comments say `cd App`; paths are now repo-root relative.
- PLAN status text says several PoCs are open (real window runs, AWS, macOS); CI now covers macOS and Windows self-tests, so check task follow-ups before assuming something is open.
- `tests/` error text references `bootstrap_aws.sh`; no such script exists yet (T18 F18-1).
- INSTALL.md is the only doc a user sees; keep it free of repo-internal paths.
- The task briefs (T12-T16) and PLAN.md sections 2/3/9 describe the pre-1.3 layout: `crimson-ledger` / `crimson-scout` no-cgo launchers that start `lib/*-ui`, with a friendly exit-78 message for missing Linux libraries. Since 1.3 there is one `crimson` executable (`shell/cmd/crimson`) and a missing WebKitGTK shows the system loader error instead; `plans/merge-apps.md` and `/BUILD.md` are current.
