-- migrate: foreign_keys off
-- An API key may be scoped: allowed exactly the operations listed in
-- api_key_operation. SQLite cannot change a CHECK in place, so api_key is
-- rebuilt; the rows kept are every one.

CREATE TABLE api_key_new (
  id BLOB NOT NULL PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  access TEXT NOT NULL CHECK (access IN ('read', 'write', 'admin', 'scoped')),
  token_hash TEXT NOT NULL UNIQUE,
  account_id BLOB NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  expires_at INTEGER,
  last_used_at INTEGER,
  created_at INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
  created_by BLOB REFERENCES account(id) ON DELETE SET NULL,
  modified_by BLOB REFERENCES account(id) ON DELETE SET NULL
);
INSERT INTO api_key_new SELECT id, name, access, token_hash, account_id, expires_at, last_used_at, created_at, modified_at, created_by, modified_by FROM api_key;
DROP TABLE api_key;
ALTER TABLE api_key_new RENAME TO api_key;
CREATE INDEX api_key_account ON api_key(account_id);

CREATE TABLE api_key_operation (
  api_key_id BLOB NOT NULL REFERENCES api_key(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  PRIMARY KEY (api_key_id, operation_id)
);
