-- Adults of different households reach each other as friends alone, and a
-- profile offer names an email, as a friend request does.

INSERT OR IGNORE INTO friendship (a_id, b_id, created_at) SELECT a_id, b_id, created_at FROM adult_link;
-- adult_link stays, empty: sync schema 1 carries it.
DELETE FROM adult_link;

-- An offer names an email, never an account, and no column of it changes
-- after it is made: sending one reads nothing of whoever holds the email,
-- and nothing its household can read of it tells what became of it. Its
-- receiver is whichever adult holds the email, the sender aside.
CREATE TABLE profile_offer_new (
  id BLOB NOT NULL PRIMARY KEY,
  profile_id BLOB NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  household_id BLOB NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  from_id BLOB NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
  created_by BLOB REFERENCES account(id) ON DELETE SET NULL,
  modified_by BLOB REFERENCES account(id) ON DELETE SET NULL,
  sync_version INTEGER NOT NULL DEFAULT 0,
  UNIQUE (profile_id, household_id, email)
);
INSERT OR IGNORE INTO profile_offer_new (id, profile_id, household_id, from_id, email, expires_at, created_at, modified_at,
    created_by, modified_by)
  SELECT o.id, o.profile_id, o.household_id, o.from_id, a.email, unixepoch() * 1000 + 2592000000, o.created_at, o.modified_at,
    o.created_by, o.modified_by
  FROM profile_offer o JOIN account a ON a.id = o.to_id WHERE a.email <> '';
DROP TABLE profile_offer;
ALTER TABLE profile_offer_new RENAME TO profile_offer;
CREATE INDEX profile_offer_from ON profile_offer(from_id);
CREATE INDEX profile_offer_household ON profile_offer(household_id);
CREATE INDEX profile_offer_email ON profile_offer(email);
CREATE INDEX profile_offer_expires ON profile_offer(expires_at);
CREATE INDEX profile_offer_sync ON profile_offer(sync_version);

-- A receiver's decline, kept apart from the offer and keyed by the
-- receiver, so neither it nor its tombstone reaches the offering household.
CREATE TABLE profile_offer_decline (
  account_id BLOB NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  offer_id BLOB NOT NULL REFERENCES profile_offer(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  sync_version INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, offer_id)
);
CREATE INDEX profile_offer_decline_offer ON profile_offer_decline(offer_id);
CREATE INDEX profile_offer_decline_sync ON profile_offer_decline(sync_version);
