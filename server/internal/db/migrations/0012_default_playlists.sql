-- Each play a profile finished, at the instant it ended, as logged since
-- this table was made; watch_state.play_count counts the earlier ones too.
-- Forgetting a watch state forgets its plays.
CREATE TABLE play (
  account_id BLOB NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  item_id BLOB NOT NULL REFERENCES item(id) ON DELETE CASCADE,
  played_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, item_id, played_at)
);
CREATE INDEX play_item ON play(item_id);
CREATE TRIGGER play_forgotten AFTER DELETE ON watch_state
BEGIN DELETE FROM play WHERE account_id = OLD.account_id AND item_id = OLD.item_id; END;

-- A smart list's order and length: by sort_field when set, else its kind's
-- fixed order, and only the first item_limit titles when set. With
-- play_days set, playCount counts only the plays of that many last days.
ALTER TABLE smart_list ADD COLUMN sort_field TEXT;
ALTER TABLE smart_list ADD COLUMN sort_descending INTEGER NOT NULL DEFAULT 0 CHECK (sort_descending IN (0,1));
ALTER TABLE smart_list ADD COLUMN item_limit INTEGER CHECK (item_limit > 0);
ALTER TABLE smart_list ADD COLUMN play_days INTEGER CHECK (play_days > 0);

-- The built-in smart playlists (smart.Defaults) each profile was given,
-- by key, so none is given twice, whatever became of it.
CREATE TABLE default_playlist_given (
  account_id BLOB NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, key)
);

-- The Smart lists task also gives the built-in playlists, so a new profile
-- or a first music library makes it due, as does this upgrade.
CREATE TRIGGER smart_play_insert AFTER INSERT ON play
BEGIN UPDATE task SET next_run_at = 0 WHERE kind = 'smart' AND next_run_at IS NOT 0; END;
CREATE TRIGGER smart_play_delete AFTER DELETE ON play
BEGIN UPDATE task SET next_run_at = 0 WHERE kind = 'smart' AND next_run_at IS NOT 0; END;
CREATE TRIGGER smart_account_insert AFTER INSERT ON account
BEGIN UPDATE task SET next_run_at = 0 WHERE kind = 'smart' AND next_run_at IS NOT 0; END;
CREATE TRIGGER smart_library_insert AFTER INSERT ON library WHEN NEW.kind = 'music'
BEGIN UPDATE task SET next_run_at = 0 WHERE kind = 'smart' AND next_run_at IS NOT 0; END;
UPDATE task SET next_run_at = 0 WHERE kind = 'smart';
