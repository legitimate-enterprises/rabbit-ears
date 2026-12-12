-- A play is finished when playback reached the end (or a client recorded a
-- play it streamed itself), not when a profile marked the item watched by
-- hand; the plays logged before this are not known to be either. A
-- finished play names the playlist or collection its session was started
-- in, the container whose progress it moves.
ALTER TABLE play ADD COLUMN finished INTEGER NOT NULL DEFAULT 0 CHECK (finished IN (0,1));
ALTER TABLE play ADD COLUMN playlist_id BLOB REFERENCES playlist(id) ON DELETE SET NULL;
ALTER TABLE play ADD COLUMN collection_id BLOB REFERENCES collection(id) ON DELETE SET NULL;
CREATE INDEX play_playlist ON play(playlist_id, account_id);
CREATE INDEX play_collection ON play(collection_id, account_id);

-- The container a session was started in, at a row of its play order.
ALTER TABLE playback_session ADD COLUMN playlist_id BLOB REFERENCES playlist(id) ON DELETE SET NULL;
ALTER TABLE playback_session ADD COLUMN collection_id BLOB REFERENCES collection(id) ON DELETE SET NULL;
CREATE INDEX playback_session_playlist ON playback_session(playlist_id);
CREATE INDEX playback_session_collection ON playback_session(collection_id);

-- A profile's place in a playlist: the row it last started from or moved
-- to, by entry and item, and that row's index seq, to continue from when
-- both are gone; started_at begins the current run through it. What plays
-- next is derived from these, the play order and the finished plays.
CREATE TABLE playlist_progress (
  account_id BLOB NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  playlist_id BLOB NOT NULL REFERENCES playlist(id) ON DELETE CASCADE,
  entry_id BLOB REFERENCES playlist_entry(id) ON DELETE SET NULL,
  item_id BLOB REFERENCES item(id) ON DELETE SET NULL,
  seq INTEGER NOT NULL CHECK (seq >= 0),
  started_at INTEGER NOT NULL,
  changed_at INTEGER NOT NULL,
  sync_version INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, playlist_id)
);
CREATE INDEX playlist_progress_playlist ON playlist_progress(playlist_id);
CREATE INDEX playlist_progress_entry ON playlist_progress(entry_id);
CREATE INDEX playlist_progress_item ON playlist_progress(item_id);
CREATE INDEX playlist_progress_sync ON playlist_progress(sync_version);

-- The same through a TMDB collection's movies.
CREATE TABLE collection_progress (
  account_id BLOB NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  collection_id BLOB NOT NULL REFERENCES collection(id) ON DELETE CASCADE,
  item_id BLOB REFERENCES item(id) ON DELETE SET NULL,
  seq INTEGER NOT NULL CHECK (seq >= 0),
  started_at INTEGER NOT NULL,
  changed_at INTEGER NOT NULL,
  sync_version INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, collection_id)
);
CREATE INDEX collection_progress_collection ON collection_progress(collection_id);
CREATE INDEX collection_progress_item ON collection_progress(item_id);
CREATE INDEX collection_progress_sync ON collection_progress(sync_version);
