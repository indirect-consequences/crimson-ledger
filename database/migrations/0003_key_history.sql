-- 0003: self-service keys (docs/plans/go-keys.md). A replaced key is removed from api_keys (so it stops working at once)
-- and kept here with the time it was revoked. Raw IP addresses are never stored, only a keyed hash.
CREATE TABLE key_history (
  key_id      TEXT    NOT NULL,
  scope       TEXT    NOT NULL,
  label       TEXT    NOT NULL,
  created_at  INTEGER NOT NULL,
  revoked_at  INTEGER NOT NULL,
  revoked_by  TEXT    NOT NULL,      -- 'self-rotation'
  replaced_by TEXT    NOT NULL,
  ip_hash     TEXT    NOT NULL,
  PRIMARY KEY (key_id, revoked_at)
) WITHOUT ROWID;

-- One self-service key per ip hash and scope per window.
CREATE TABLE key_limits (
  ip_hash    TEXT    NOT NULL,
  scope      TEXT    NOT NULL,
  last_at    INTEGER NOT NULL,
  PRIMARY KEY (ip_hash, scope)
) WITHOUT ROWID;
ALTER TABLE api_keys ADD COLUMN ip_hash TEXT;
