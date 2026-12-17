-- A friend request or profile offer the profile addressed declined pairs
-- it with no one, as the 0028 rule otherwise does while the request or
-- offer lasts. This replaces account_visible_rule, refills account_visible
-- and adds the visible_* triggers of the two decline tables.

DROP VIEW account_visible_rule;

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
      AND NOT EXISTS (SELECT 1 FROM friend_request_decline d WHERE d.account_id = a.id AND d.request_id = r.id)
  UNION
  SELECT a.id, o.from_id FROM membership p JOIN account a ON a.id = p.account_id JOIN profile_offer o ON a.email = o.email
    WHERE a.id <> o.from_id
      AND NOT EXISTS (SELECT 1 FROM profile_offer_decline d WHERE d.account_id = a.id AND d.offer_id = o.id)
  UNION
  SELECT a.id, o.profile_id FROM membership p JOIN account a ON a.id = p.account_id JOIN profile_offer o ON a.email = o.email
    WHERE a.id <> o.from_id
      AND NOT EXISTS (SELECT 1 FROM profile_offer_decline d WHERE d.account_id = a.id AND d.offer_id = o.id);

DELETE FROM account_visible
  WHERE (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible_rule);

INSERT INTO account_visible (profile_id, account_id) SELECT profile_id, account_id FROM account_visible_rule
  WHERE (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible);

CREATE TRIGGER visible_friend_request_decline_insert AFTER INSERT ON friend_request_decline BEGIN
  DELETE FROM account_visible WHERE profile_id = NEW.account_id
    AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible_rule WHERE profile_id = NEW.account_id);
END;

CREATE TRIGGER visible_friend_request_decline_delete AFTER DELETE ON friend_request_decline BEGIN
  INSERT INTO account_visible (profile_id, account_id) SELECT profile_id, account_id FROM account_visible_rule
    WHERE profile_id = OLD.account_id AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible);
END;

CREATE TRIGGER visible_profile_offer_decline_insert AFTER INSERT ON profile_offer_decline BEGIN
  DELETE FROM account_visible WHERE profile_id = NEW.account_id
    AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible_rule WHERE profile_id = NEW.account_id);
END;

CREATE TRIGGER visible_profile_offer_decline_delete AFTER DELETE ON profile_offer_decline BEGIN
  INSERT INTO account_visible (profile_id, account_id) SELECT profile_id, account_id FROM account_visible_rule
    WHERE profile_id = OLD.account_id AND (profile_id, account_id) NOT IN (SELECT profile_id, account_id FROM account_visible);
END;
