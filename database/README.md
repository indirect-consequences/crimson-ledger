# database

Owner of the SQLite file: connection setup, the embedded schema migrations, maintenance operations and the
`crimson-db` CLI. The DynamoDB table definition lives in `dynamodb/`. Queries against the data live in
`internal/store/sqlitestore`, not here.

| Path | Role |
|---|---|
| `db.go` | `Open(path)`: private file/dir creation, pragmas, single connection |
| `migrate.go` | `Migrate`, `Version`, `ErrNewerDatabase`, migration discovery |
| `migrations/` | `embed.go` (`migrations.FS`) and `0001_init.sql` |
| `maintenance.go` | `Prune`, `Backup`, `Integrity`, `Vacuum` |
| `cmd/crimson-db/` | CLI (`main.go`, `run.go`) |
| `dynamodb/` | `table.json` and the key layout (`README.md`, `NOTES.md`) |

## Open (`db.go`)

* Creates the parent dir 0700 and the file 0600 before SQLite sees it; refuses a symlink at the path.
* Driver `modernc.org/sqlite` (pure Go, works with `CGO_ENABLED=0`). Pragmas via DSN, applied to every connection: `journal_mode(WAL)`, `busy_timeout(5000)`, `foreign_keys(ON)`, `synchronous(NORMAL)`.
* `SetMaxOpenConns(1)`: a pool of one serializes access and avoids SQLITE_BUSY. Do not hold a `Rows` open while issuing another query on the same `*sql.DB` (it would deadlock).

## Schema (`migrations/0001_init.sql`)

All times are epoch milliseconds; `ruleset` is `normal|pvp|rp|rppvp` (CHECK) and part of every key.

| Table | Key | Notes |
|---|---|---|
| `contacts` | (ruleset, guid) WITHOUT ROWID | name, raw, reaction (`friendly|hostile|neutral`), first_seen, last_seen, last_map/x/y/kind (nullable, kind `exact|approx`); index `contacts_by_seen (ruleset, last_seen DESC)` |
| `contact_words` | (ruleset, word, guid) | one row per normalized name word; prefix search = range scan |
| `fixes` | (ruleset, guid, t, map_id) | x, y, kind; index `fixes_by_time (t)` for pruning |
| `charts` | map_id | zone, rectangle x0 y0 x1 y1 |
| `kills` | (ruleset, t, killer, victim) | map_id; index `kills_by_killer (ruleset, killer)` |
| `ping_versions` | ruleset | version counter (ETag tripwire) |
| `batches` | batch_id | received_at; idempotency markers |
| `api_keys` | id | scope `ingest|view`, label, hash BLOB, created_at, expires_at, disabled, last_used_at |
| `schema_migrations` | version | applied_at (created by `Migrate` itself, not by a migration) |

Note: `fixes`, `kills`, `contact_words` have no declared foreign keys, so `foreign_keys(ON)` and `PRAGMA foreign_key_check` are currently defensive only.

## Migrations (`migrate.go`)

* Files are `NNNN_name.sql` (regex `^(\d{4})_[a-z0-9_]+\.sql$`), embedded with `//go:embed *.sql`. Any other file name in the directory is an error. Versions must be exactly 1..N with no gap or duplicate.
* `Migrate` creates `schema_migrations`, then applies each migration newer than `MAX(version)`, each in its own transaction together with its `schema_migrations` row; failure rolls back that migration.
* Forward-only. If the database version is above the newest embedded one it returns `ErrNewerDatabase` (old binary on a newer file).
* Convention enforced by test: a migration containing `DROP` must also contain the marker `-- DESTRUCTIVE`.
* Adding a migration: next number, `.sql` in `migrations/`, no code change. Whole statement list runs through one `Exec`.

## Maintenance (`maintenance.go`)

* `Prune(ctx, db, cutoffMs)`: deletes fixes with `t < cutoff` and batches with `received_at < cutoff`, in chunks of 10000 rows. Never touches contacts, kills, charts or keys (unlike `sqlitestore.Prune`, which also deletes kills).
* `Backup(ctx, db, dir, keep)`: `VACUUM INTO 'dir/ledger-YYYYMMDD-HHMMSS.db'` (UTC, path quote-escaped), chmod 0600, then keeps the newest `keep` files matching `ledger-*.db`. Same-second backups collide (VACUUM INTO fails on an existing file). `keep <= 0` deletes nothing. `DefaultKeepBackups = 7`.
* `Integrity`: `PRAGMA integrity_check` must be `ok`, and `foreign_key_check` must return no rows.
* `Vacuum`: plain `VACUUM`.

## CLI (`cmd/crimson-db`)

`crimson-db [--db PATH] migrate | status | backup [--keep N] | prune [--days N] | check | vacuum`

* Exit codes: 0 ok, 1 error, 2 usage. Output goes to the injected writer (`run(args, out)`), so it is testable.
* DB path: `--db`, else `db_path` from `api.json` (`config.Load("api.json", config.APIDefaults)` then `ExpandedDBPath`). `config.EnsureHome()` runs first.
* `migrate` applies then prints `<path>: schema version N`; `status` prints the version only (it opens with `database.Open`, which does not migrate).
* `backup` writes into `<home>/data/backups`. `prune --days` defaults to config `RetentionDays`; `< 1` is a usage error. Cutoff = now - days.
* `check` prints `ok`.

## Gotchas

* `database.Open` does not migrate; `sqlitestore.Open` does. The CLI `migrate` is for manual/ops use.
* Opening creates the file even for typo'd paths.
* `Backup` assumes the destination is writable and not on a path containing characters SQLite cannot handle; backups are a full copy including api key hashes (0600).
* Windows: file mode assertions are skipped in tests (`skipModeChecksOnWindows`).
* The SQLite schema and `internal/store` rules are coupled: changing a key or CHECK needs a migration plus contract-suite review.

## Tests

`go test ./database/...`: `db_test.go` (pragmas, 0600/0700, symlink refusal), `migrate_test.go` (fresh, idempotent, rollback of a broken migration, newer-DB refusal, forward migration, bad names, sequential files, DESTRUCTIVE marker, CHECK constraints), `maintenance_test.go` (backup openable/mode/retention/quote escaping, prune scope and chunking, integrity, vacuum, closed DB errors), `cmd/crimson-db/main_test.go` (status, usage errors, backup/prune/check/vacuum, error paths, `--db` override).
