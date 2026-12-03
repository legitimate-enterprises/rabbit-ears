-- Outgoing email: the mail server the server sends through, off until an
-- admin turns it on, and the password resets it mails.

ALTER TABLE server_info ADD COLUMN email_enabled INTEGER NOT NULL DEFAULT 0 CHECK (email_enabled IN (0, 1));
ALTER TABLE server_info ADD COLUMN smtp_host TEXT;
ALTER TABLE server_info ADD COLUMN smtp_port INTEGER NOT NULL DEFAULT 465 CHECK (smtp_port BETWEEN 1 AND 65535);
ALTER TABLE server_info ADD COLUMN smtp_encryption TEXT NOT NULL DEFAULT 'tls' CHECK (smtp_encryption IN ('tls', 'starttls'));
ALTER TABLE server_info ADD COLUMN smtp_username TEXT;
-- A secret, as tmdb_key is: never served or logged.
ALTER TABLE server_info ADD COLUMN smtp_password TEXT;
ALTER TABLE server_info ADD COLUMN email_from TEXT;

-- A reset is found by its token's hash alone; the token itself is only ever
-- mailed. Redeeming one deletes it, and an account holds at most one.
CREATE TABLE password_reset (
  id BLOB NOT NULL PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  account_id BLOB NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  modified_at INTEGER NOT NULL
);
CREATE INDEX password_reset_account ON password_reset(account_id);
CREATE INDEX password_reset_expires ON password_reset(expires_at);
