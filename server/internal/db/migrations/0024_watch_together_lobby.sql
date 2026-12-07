-- A Watch together is a lobby of any number of members with no roles, open
-- until it ends: the member table loses role and its one-per-role rule, and
-- the 5-minute window to join goes. started_at is the first play; ended_by
-- is the member who ended it for all.

CREATE TABLE watch_together_member_new (
  watch_together_id BLOB NOT NULL REFERENCES watch_together(id) ON DELETE CASCADE,
  account_id BLOB NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  device_id BLOB NOT NULL REFERENCES device(id) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (watch_together_id, device_id)
);
INSERT INTO watch_together_member_new SELECT watch_together_id, account_id, device_id, joined_at, last_seen_at FROM watch_together_member;
DROP TABLE watch_together_member;
ALTER TABLE watch_together_member_new RENAME TO watch_together_member;
CREATE INDEX watch_together_member_account ON watch_together_member(account_id);

ALTER TABLE watch_together DROP COLUMN join_by;
ALTER TABLE watch_together ADD COLUMN started_at INTEGER;
ALTER TABLE watch_together ADD COLUMN ended_by BLOB REFERENCES account(id) ON DELETE SET NULL;
