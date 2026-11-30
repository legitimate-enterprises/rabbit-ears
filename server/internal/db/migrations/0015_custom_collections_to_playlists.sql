-- migrate: foreign_keys off
-- Collections are TMDB's alone. Each custom collection becomes a movies
-- playlist of its household's adult, shared with the household to write:
-- its name, gaining " (collection)" when the adult already has a playlist
-- of that name or an earlier collection of the household had it (by
-- created_at, then id); its audit fields; its movies in the order it
-- showed them; and its rules, sorted by year as it showed them unless a
-- limit makes its own sort choose them. A playlist entry naming one
-- becomes its movies there, and every playlist that held one is ranked
-- anew. Ranks are the keys NKeysBetween("", "", n) makes (playlist/rank.go);
-- ids are UUIDv7, each at its row's creation. No row is stamped: every
-- client snapshots after a migration (replica.Migrate).

CREATE TEMP TABLE converted AS
  SELECT c.id AS collection_id, h.adult_id AS owner, h.id AS household_id,
    CASE WHEN EXISTS (SELECT 1 FROM playlist p WHERE p.account_id = h.adult_id AND NOT p.station_owned AND p.name = c.name COLLATE NOCASE)
      OR EXISTS (SELECT 1 FROM collection o WHERE o.source = 'custom' AND o.household_id = c.household_id AND o.name = c.name COLLATE NOCASE
        AND (o.created_at, o.id) < (c.created_at, c.id))
    THEN c.name || ' (collection)' ELSE c.name END AS name,
    c.created_at, c.modified_at, c.created_by, c.modified_by
  FROM collection c JOIN household h ON h.id = c.household_id WHERE c.source = 'custom';

-- Each row inserted gets id, a UUIDv7 at Unix ms at: that time, version 7,
-- the RFC 9562 variant and random bits.
CREATE TEMP TABLE new_id (ref NOT NULL PRIMARY KEY, at INTEGER NOT NULL, id BLOB);
CREATE TEMP TRIGGER new_id_mint AFTER INSERT ON new_id BEGIN
  UPDATE new_id SET id = unhex(printf('%012x', NEW.at) || '7' || substr(hex(randomblob(2)), 2) || substr('89ab', 1 + abs(random()) % 4, 1)
    || substr(hex(randomblob(8)), 2)) WHERE rowid = NEW.rowid;
END;

ALTER TABLE converted ADD COLUMN playlist_id BLOB;
INSERT INTO new_id (ref, at) SELECT collection_id, created_at FROM converted;
UPDATE converted SET playlist_id = (SELECT id FROM new_id WHERE ref = converted.collection_id);
DELETE FROM new_id;

INSERT INTO playlist (id, account_id, name, kind, created_at, modified_at, created_by, modified_by)
  SELECT playlist_id, owner, name, 'movies', created_at, modified_at, created_by, modified_by FROM converted;
INSERT INTO playlist_household_share (playlist_id, household_id, access, created_at)
  SELECT playlist_id, household_id, 'write', created_at FROM converted;

UPDATE smart_list SET playlist_id = c.playlist_id, collection_id = NULL,
    sort_field = CASE WHEN smart_list.item_limit IS NOT NULL AND smart_list.sort_field IS NOT NULL THEN smart_list.sort_field ELSE 'year' END,
    sort_descending = CASE WHEN smart_list.item_limit IS NOT NULL AND smart_list.sort_field IS NOT NULL THEN smart_list.sort_descending ELSE 0 END
  FROM converted c WHERE c.collection_id = smart_list.collection_id;

-- Each converted playlist's movies, and each playlist that held a custom
-- collection with that entry replaced by the collection's movies, in
-- order: n from 0 in each playlist. entry_id is a kept entry's; a new
-- one takes the audit fields of what it stands for, and its id is at at.
-- The movies of a collection keep collection.Order.
CREATE TEMP TABLE placed (playlist_id BLOB NOT NULL, n INTEGER NOT NULL CHECK (n < 242234), entry_id BLOB, item_id BLOB,
  collection_id BLOB, edition_id BLOB, added_at INTEGER, created_at INTEGER, modified_at INTEGER, created_by BLOB, modified_by BLOB,
  at INTEGER, rank TEXT);
CREATE TEMP VIEW collection_order AS
  SELECT collection_id, item_id, position IS NULL AS o1, position AS o2, date IS NULL AS o3, date AS o4, sort_title AS o5
  FROM (SELECT cm.collection_id, cm.item_id, cm.position, item.sort_title,
      COALESCE((SELECT md.release_date FROM item_shown md WHERE md.item_id = item.id), CAST(item.parsed_year AS TEXT)) AS date
    FROM collection_movie cm JOIN item ON item.id = cm.item_id);

INSERT INTO placed (playlist_id, n, item_id, added_at, created_at, modified_at, at)
  SELECT c.playlist_id, ROW_NUMBER() OVER (PARTITION BY c.playlist_id ORDER BY o.o1, o.o2, o.o3, o.o4, o.o5 COLLATE NOCASE, o.item_id) - 1,
    o.item_id, now.ms, now.ms, now.ms, now.ms
  FROM converted c JOIN collection_order o ON o.collection_id = c.collection_id
    CROSS JOIN (SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS ms) now;

INSERT INTO placed (playlist_id, n, entry_id, item_id, collection_id, edition_id, added_at, created_at, modified_at, created_by, modified_by, at)
  SELECT playlist_id, ROW_NUMBER() OVER (PARTITION BY playlist_id ORDER BY rank, eid, o1, o2, o3, o4, o5 COLLATE NOCASE, item_id) - 1,
    entry_id, item_id, collection_id, edition_id, added_at, created_at, modified_at, created_by, modified_by, at
  FROM (
    SELECT e.playlist_id, e.rank, e.id AS eid, 0 AS o1, 0 AS o2, 0 AS o3, '' AS o4, '' AS o5, e.id AS entry_id, e.item_id,
      e.collection_id, e.edition_id, e.added_at, e.created_at, e.modified_at, e.created_by, e.modified_by, NULL AS at
    FROM playlist_entry e
    WHERE e.playlist_id IN (SELECT playlist_id FROM playlist_entry WHERE collection_id IN (SELECT collection_id FROM converted))
      AND (e.collection_id IS NULL OR e.collection_id NOT IN (SELECT collection_id FROM converted))
    UNION ALL
    SELECT e.playlist_id, e.rank, e.id, o.o1, o.o2, o.o3, o.o4, o.o5, NULL, o.item_id, NULL, NULL, e.added_at, e.created_at,
      e.modified_at, e.created_by, e.modified_by, e.created_at
    FROM playlist_entry e JOIN collection_order o ON o.collection_id = e.collection_id
    WHERE e.collection_id IN (SELECT collection_id FROM converted));
DROP VIEW collection_order;

UPDATE placed SET rank = CASE WHEN n < 62 THEN 'a' || substr(d, n + 1, 1)
    WHEN n < 3906 THEN 'b' || substr(d, (n - 62) / 62 + 1, 1) || substr(d, (n - 62) % 62 + 1, 1)
    ELSE 'c' || substr(d, (n - 3906) / 3844 + 1, 1) || substr(d, (n - 3906) / 62 % 62 + 1, 1) || substr(d, (n - 3906) % 62 + 1, 1) END
  FROM (SELECT '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' AS d);

INSERT INTO new_id (ref, at) SELECT rowid, at FROM placed WHERE entry_id IS NULL;
INSERT INTO playlist_entry (id, playlist_id, item_id, rank, added_at, created_at, modified_at, created_by, modified_by)
  SELECT n.id, p.playlist_id, p.item_id, p.rank, p.added_at, p.created_at, p.modified_at, p.created_by, p.modified_by
  FROM placed p JOIN new_id n ON n.ref = p.rowid WHERE p.entry_id IS NULL;
UPDATE playlist_entry SET rank = p.rank, modified_at = CAST(unixepoch('subsec') * 1000 AS INTEGER), modified_by = NULL
  FROM placed p WHERE p.entry_id = playlist_entry.id AND playlist_entry.rank IS NOT p.rank;

-- Foreign keys are off, so nothing cascades from here on.
UPDATE station_program SET entry_id = NULL
  WHERE entry_id IN (SELECT id FROM playlist_entry WHERE collection_id IN (SELECT collection_id FROM converted));
DELETE FROM playlist_entry WHERE collection_id IN (SELECT collection_id FROM converted);
DELETE FROM collection_movie WHERE collection_id IN (SELECT collection_id FROM converted);

DROP TRIGGER collection_tmdb_empty;
CREATE TABLE collection_new (
  id BLOB NOT NULL PRIMARY KEY,
  tmdb_id INTEGER NOT NULL UNIQUE,
  name TEXT NOT NULL,
  overview TEXT,
  poster_path TEXT,
  backdrop_path TEXT,
  created_at INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
  sync_version INTEGER NOT NULL DEFAULT 0
);
INSERT INTO collection_new (id, tmdb_id, name, overview, poster_path, backdrop_path, created_at, modified_at, sync_version)
  SELECT id, tmdb_id, name, overview, poster_path, backdrop_path, created_at, modified_at, sync_version FROM collection WHERE source = 'tmdb';
DROP TABLE collection;
ALTER TABLE collection_new RENAME TO collection;
CREATE INDEX collection_sync ON collection(sync_version);
ALTER TABLE collection_movie DROP COLUMN position;
CREATE TRIGGER collection_tmdb_empty AFTER DELETE ON collection_movie
BEGIN
  DELETE FROM collection WHERE id = OLD.collection_id AND NOT EXISTS (SELECT 1 FROM collection_movie WHERE collection_id = OLD.collection_id);
END;

CREATE TABLE smart_list_new (
  id BLOB NOT NULL PRIMARY KEY,
  playlist_id BLOB NOT NULL UNIQUE REFERENCES playlist(id) ON DELETE CASCADE,
  match TEXT NOT NULL CHECK (match IN ('all','any')),
  created_at INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
  created_by BLOB REFERENCES account(id) ON DELETE SET NULL,
  modified_by BLOB REFERENCES account(id) ON DELETE SET NULL,
  sync_version INTEGER NOT NULL DEFAULT 0,
  sort_field TEXT,
  sort_descending INTEGER NOT NULL DEFAULT 0 CHECK (sort_descending IN (0,1)),
  item_limit INTEGER CHECK (item_limit > 0),
  play_days INTEGER CHECK (play_days > 0)
);
INSERT INTO smart_list_new (id, playlist_id, match, created_at, modified_at, created_by, modified_by, sync_version, sort_field,
    sort_descending, item_limit, play_days)
  SELECT id, playlist_id, match, created_at, modified_at, created_by, modified_by, sync_version, sort_field, sort_descending, item_limit,
    play_days FROM smart_list;
DROP TABLE smart_list;
ALTER TABLE smart_list_new RENAME TO smart_list;
CREATE INDEX smart_list_sync ON smart_list(sync_version);

-- The Smart lists task applies the moved rules under their playlists' kind.
UPDATE task SET next_run_at = 0 WHERE kind = 'smart';

DROP TABLE placed;
DROP TABLE new_id;
DROP TABLE converted;
