-- A household's own scope version: the version of the latest change after
-- which its clients snapshot, a device moving into it. sync_clock's
-- scope_version still moves for every household at once.
CREATE TABLE sync_scope (
  household_id BLOB NOT NULL PRIMARY KEY REFERENCES household(id) ON DELETE CASCADE,
  version INTEGER NOT NULL
);
