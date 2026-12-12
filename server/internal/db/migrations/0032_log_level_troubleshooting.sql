-- migrate: foreign_keys off
-- A log entry's level admits troubleshooting: a report a person sent from a
-- client's Troubleshooting page, which is no severity. SQLite cannot change
-- a CHECK in place, so the table is rebuilt; the rows kept are every one.

CREATE TABLE log_entry_new (
  id BLOB NOT NULL PRIMARY KEY,
  at INTEGER NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('debug','info','warn','error','troubleshooting')),
  source TEXT NOT NULL,
  message TEXT NOT NULL,
  session_id BLOB,
  item_id BLOB,
  ffmpeg_command TEXT,
  transcode_reason TEXT,
  created_at INTEGER NOT NULL,
  modified_at INTEGER NOT NULL
);
INSERT INTO log_entry_new SELECT id, at, level, source, message, session_id, item_id, ffmpeg_command, transcode_reason, created_at, modified_at FROM log_entry;
DROP TABLE log_entry;
ALTER TABLE log_entry_new RENAME TO log_entry;
CREATE INDEX log_entry_at ON log_entry(at, id);
CREATE INDEX log_entry_source ON log_entry(source, at, id);
