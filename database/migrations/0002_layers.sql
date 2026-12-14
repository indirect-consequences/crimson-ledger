-- 0002: the layer the scout was in (docs/plans/go-layers.md). Optional everywhere: old rows and old scouts have none.
ALTER TABLE contacts ADD COLUMN last_layer TEXT;
ALTER TABLE fixes ADD COLUMN layer TEXT;
ALTER TABLE kills ADD COLUMN layer TEXT;
CREATE INDEX contacts_by_layer ON contacts (ruleset, last_layer, last_seen DESC);

-- One row per layer seen on a ruleset. label_no numbers layers per server (the first number of the key) in the order
-- they were first seen and is never reused, so "Layer 2" always means the same layer.
CREATE TABLE layers (
  ruleset    TEXT    NOT NULL,
  layer      TEXT    NOT NULL,
  server_id  TEXT    NOT NULL,
  label_no   INTEGER NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  PRIMARY KEY (ruleset, layer)
) WITHOUT ROWID;
