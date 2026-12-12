-- account_visible pairs each profile, one in some household, with each
-- other account it may see: one sharing a household with it or its friend,
-- as account.SeesOf answers, while that account is not revoked and has
-- joined; and, for the profile addressed alone, the sender of a friend
-- request to its email and the sender and the profile of a profile offer to
-- its email. account_visible_rule is that rule over the current rows; the
-- visible_* triggers keep the table equal to it in the transaction of every
-- write that changes it. A change to the rule replaces the view and
-- refills the table.

CREATE TABLE account_visible (
  profile_id BLOB NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  account_id BLOB NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  sync_version INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (profile_id, account_id)
);
CREATE INDEX account_visible_account ON account_visible(account_id);
CREATE INDEX account_visible_sync ON account_visible(sync_version);

CREATE VIEW account_visible_rule AS
  SELECT p.account_id AS profile_id, a.id AS account_id
    FROM membership p JOIN membership q ON q.household_id = p.household_id JOIN account a ON a.id = q.account_id
    WHERE a.id <> p.account_id AND a.revoked_at IS NULL AND (a.kind = 'kid' OR a.password_hash IS NOT NULL)
  UNION
  SELECT p.account_id, a.id
    FROM membership p JOIN friendship f ON p.account_id IN (f.a_id, f.b_id)
    JOIN account a ON a.id = CASE WHEN f.a_id = p.account_id THEN f.b_id ELSE f.a_id END
    WHERE a.id <> p.account_id AND a.revoked_at IS NULL AND (a.kind = 'kid' OR a.password_hash IS NOT NULL)
  UNION
  SELECT a.id, r.from_id FROM membership p JOIN account a ON a.id = p.account_id JOIN friend_request r ON a.email = r.email
    WHERE a.id <> r.from_id
  UNION
  SELECT a.id, o.from_id FROM membership p JOIN account a ON a.id = p.account_id JOIN profile_offer o ON a.email = o.email
    WHERE a.id <> o.from_id
  UNION
  SELECT a.id, o.profile_id FROM membership p JOIN account a ON a.id = p.account_id JOIN profile_offer o ON a.email = o.email
    WHERE a.id <> o.from_id;

INSERT INTO account_visible (profile_id, account_id) SELECT profile_id, account_id FROM account_visible_rule;

-- Each trigger refreshes the pairs naming the accounts its write can change
-- the pairs of; every pair a write changes names one of them.

CREATE TRIGGER visible_friendship_insert AFTER INSERT ON friendship BEGIN
  DELETE FROM account_visible WHERE (profile_id IN (NEW.a_id, NEW.b_id) OR account_id IN (NEW.a_id, NEW.b_id))
    AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible_rule
      WHERE profile_id IN (NEW.a_id, NEW.b_id) OR account_id IN (NEW.a_id, NEW.b_id));
  INSERT INTO account_visible (profile_id, account_id) SELECT profile_id, account_id FROM account_visible_rule
    WHERE (profile_id IN (NEW.a_id, NEW.b_id) OR account_id IN (NEW.a_id, NEW.b_id))
      AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible);
END;

CREATE TRIGGER visible_friendship_delete AFTER DELETE ON friendship BEGIN
  DELETE FROM account_visible WHERE (profile_id IN (OLD.a_id, OLD.b_id) OR account_id IN (OLD.a_id, OLD.b_id))
    AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible_rule
      WHERE profile_id IN (OLD.a_id, OLD.b_id) OR account_id IN (OLD.a_id, OLD.b_id));
  INSERT INTO account_visible (profile_id, account_id) SELECT profile_id, account_id FROM account_visible_rule
    WHERE (profile_id IN (OLD.a_id, OLD.b_id) OR account_id IN (OLD.a_id, OLD.b_id))
      AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible);
END;

CREATE TRIGGER visible_household_member_insert AFTER INSERT ON household_member BEGIN
  DELETE FROM account_visible WHERE (profile_id = NEW.account_id OR account_id = NEW.account_id)
    AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible_rule
      WHERE profile_id = NEW.account_id OR account_id = NEW.account_id);
  INSERT INTO account_visible (profile_id, account_id) SELECT profile_id, account_id FROM account_visible_rule
    WHERE (profile_id = NEW.account_id OR account_id = NEW.account_id)
      AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible);
END;

CREATE TRIGGER visible_household_member_delete AFTER DELETE ON household_member BEGIN
  DELETE FROM account_visible WHERE (profile_id = OLD.account_id OR account_id = OLD.account_id)
    AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible_rule
      WHERE profile_id = OLD.account_id OR account_id = OLD.account_id);
  INSERT INTO account_visible (profile_id, account_id) SELECT profile_id, account_id FROM account_visible_rule
    WHERE (profile_id = OLD.account_id OR account_id = OLD.account_id)
      AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible);
END;

CREATE TRIGGER visible_account_insert AFTER INSERT ON account BEGIN
  INSERT INTO account_visible (profile_id, account_id) SELECT profile_id, account_id FROM account_visible_rule
    WHERE (profile_id = NEW.id OR account_id = NEW.id)
      AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible);
END;

CREATE TRIGGER visible_account_update AFTER UPDATE OF household_id, email, revoked_at, kind, password_hash ON account
WHEN OLD.household_id IS NOT NEW.household_id OR OLD.email IS NOT NEW.email
  OR (OLD.revoked_at IS NULL) IS NOT (NEW.revoked_at IS NULL) OR OLD.kind IS NOT NEW.kind
  OR (OLD.password_hash IS NULL) IS NOT (NEW.password_hash IS NULL)
BEGIN
  DELETE FROM account_visible WHERE (profile_id = NEW.id OR account_id = NEW.id)
    AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible_rule
      WHERE profile_id = NEW.id OR account_id = NEW.id);
  INSERT INTO account_visible (profile_id, account_id) SELECT profile_id, account_id FROM account_visible_rule
    WHERE (profile_id = NEW.id OR account_id = NEW.id)
      AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible);
END;

-- Before the account goes, so whatever its pairs' deletion fires still
-- finds its households.
CREATE TRIGGER visible_account_delete BEFORE DELETE ON account BEGIN
  DELETE FROM account_visible WHERE profile_id = OLD.id OR account_id = OLD.id;
END;

CREATE TRIGGER visible_friend_request_insert AFTER INSERT ON friend_request BEGIN
  INSERT INTO account_visible (profile_id, account_id) SELECT profile_id, account_id FROM account_visible_rule
    WHERE account_id = NEW.from_id AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible);
END;

CREATE TRIGGER visible_friend_request_update AFTER UPDATE OF from_id, email ON friend_request BEGIN
  DELETE FROM account_visible WHERE (profile_id IN (OLD.from_id, NEW.from_id) OR account_id IN (OLD.from_id, NEW.from_id))
    AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible_rule
      WHERE profile_id IN (OLD.from_id, NEW.from_id) OR account_id IN (OLD.from_id, NEW.from_id));
  INSERT INTO account_visible (profile_id, account_id) SELECT profile_id, account_id FROM account_visible_rule
    WHERE (profile_id IN (OLD.from_id, NEW.from_id) OR account_id IN (OLD.from_id, NEW.from_id))
      AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible);
END;

CREATE TRIGGER visible_friend_request_delete AFTER DELETE ON friend_request BEGIN
  DELETE FROM account_visible WHERE account_id = OLD.from_id
    AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible_rule WHERE account_id = OLD.from_id);
END;

CREATE TRIGGER visible_profile_offer_insert AFTER INSERT ON profile_offer BEGIN
  INSERT INTO account_visible (profile_id, account_id) SELECT profile_id, account_id FROM account_visible_rule
    WHERE account_id IN (NEW.from_id, NEW.profile_id)
      AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible);
END;

CREATE TRIGGER visible_profile_offer_update AFTER UPDATE OF profile_id, from_id, email ON profile_offer BEGIN
  DELETE FROM account_visible WHERE account_id IN (OLD.from_id, OLD.profile_id, NEW.from_id, NEW.profile_id)
    AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible_rule
      WHERE account_id IN (OLD.from_id, OLD.profile_id, NEW.from_id, NEW.profile_id));
  INSERT INTO account_visible (profile_id, account_id) SELECT profile_id, account_id FROM account_visible_rule
    WHERE account_id IN (OLD.from_id, OLD.profile_id, NEW.from_id, NEW.profile_id)
      AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible);
END;

CREATE TRIGGER visible_profile_offer_delete AFTER DELETE ON profile_offer BEGIN
  DELETE FROM account_visible WHERE account_id IN (OLD.from_id, OLD.profile_id)
    AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible_rule
      WHERE account_id IN (OLD.from_id, OLD.profile_id));
END;
