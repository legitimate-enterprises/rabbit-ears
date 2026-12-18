-- Webhooks: URLs the server POSTs live events to, signed with the webhook's
-- secret, which signing needs in the clear. last_* describe the latest
-- delivery attempt; last_status is 0 when nothing answered.
CREATE TABLE webhook (
  id BLOB NOT NULL PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  url TEXT NOT NULL CHECK (length(url) > 0),
  secret TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  last_attempt_at INTEGER,
  last_status INTEGER,
  last_error TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
  created_by BLOB REFERENCES account(id) ON DELETE SET NULL,
  modified_by BLOB REFERENCES account(id) ON DELETE SET NULL
);

-- The event kinds a webhook wants.
CREATE TABLE webhook_kind (
  webhook_id BLOB NOT NULL REFERENCES webhook(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  PRIMARY KEY (webhook_id, kind)
);
