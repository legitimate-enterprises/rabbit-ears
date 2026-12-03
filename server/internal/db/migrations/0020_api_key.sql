-- API keys: bearer credentials an admin makes for scripts and other apps.
-- A key acts as the admin who made it, account_id, and goes with their
-- account. It is found by its secret's hash alone; the secret itself is
-- shown once, when made or rotated.
CREATE TABLE api_key (
  id BLOB NOT NULL PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  access TEXT NOT NULL CHECK (access IN ('read', 'write', 'admin')),
  token_hash TEXT NOT NULL UNIQUE,
  account_id BLOB NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  expires_at INTEGER,
  last_used_at INTEGER,
  created_at INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
  created_by BLOB REFERENCES account(id) ON DELETE SET NULL,
  modified_by BLOB REFERENCES account(id) ON DELETE SET NULL
);
CREATE INDEX api_key_account ON api_key(account_id);
