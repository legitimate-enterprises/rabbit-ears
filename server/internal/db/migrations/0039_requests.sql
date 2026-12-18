-- Requests are server settings: off until an admin turns them on, and
-- approved by hand until one chooses automatic approval.

ALTER TABLE server_info ADD COLUMN requests_enabled INTEGER NOT NULL DEFAULT 0 CHECK (requests_enabled IN (0, 1));
ALTER TABLE server_info ADD COLUMN requests_auto_approve INTEGER NOT NULL DEFAULT 0 CHECK (requests_auto_approve IN (0, 1));

-- A request for a title TMDB lists that the library lacks: one per title,
-- its seasons when it is a show, and the profiles' accounts that asked.

CREATE TABLE media_request (
  id BLOB NOT NULL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('movie', 'show')),
  tmdb_id INTEGER NOT NULL,
  tvdb_id INTEGER,
  title TEXT NOT NULL,
  release_date TEXT,
  poster_path TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'declined', 'processing', 'failed', 'available')),
  reason TEXT,
  external_ref TEXT,
  imported_at INTEGER,
  created_at INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
  created_by BLOB REFERENCES account(id) ON DELETE SET NULL,
  modified_by BLOB REFERENCES account(id) ON DELETE SET NULL,
  UNIQUE (kind, tmdb_id)
);

CREATE INDEX media_request_created_by ON media_request (created_by);
CREATE INDEX media_request_modified_by ON media_request (modified_by);

CREATE TABLE media_request_season (
  request_id BLOB NOT NULL REFERENCES media_request(id) ON DELETE CASCADE,
  season_number INTEGER NOT NULL CHECK (season_number >= 1),
  available INTEGER NOT NULL DEFAULT 0 CHECK (available IN (0, 1)),
  PRIMARY KEY (request_id, season_number)
);

CREATE TABLE media_request_requester (
  request_id BLOB NOT NULL REFERENCES media_request(id) ON DELETE CASCADE,
  account_id BLOB NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (request_id, account_id)
);

CREATE INDEX media_request_requester_account ON media_request_requester (account_id);
