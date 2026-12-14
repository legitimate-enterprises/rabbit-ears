-- An action's UUID, of any version, is 16 bytes like every other id.
CREATE TABLE sync_action_new (
  device_id BLOB NOT NULL REFERENCES device(id) ON DELETE CASCADE,
  uuid BLOB NOT NULL CHECK (length(uuid) = 16),
  result TEXT NOT NULL CHECK (result IN ('accepted','rejected')),
  code TEXT,
  processed_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, uuid)
);
INSERT INTO sync_action_new (device_id, uuid, result, code, processed_at)
SELECT device_id, unhex(replace(uuid, '-', '')), result, code, processed_at FROM sync_action;
DROP TABLE sync_action;
ALTER TABLE sync_action_new RENAME TO sync_action;
CREATE INDEX sync_action_processed ON sync_action(processed_at);
