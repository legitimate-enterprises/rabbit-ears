-- What admins read of a playback session beside its plan: where the device
-- reached the server from and whether that is the server's own network,
-- whether it is paused, and the station it is tuned in to. Sessions from
-- before stay NULL: unknown, not false.

ALTER TABLE playback_session ADD COLUMN client_ip TEXT;
ALTER TABLE playback_session ADD COLUMN local INTEGER CHECK (local IN (0,1));
ALTER TABLE playback_session ADD COLUMN paused INTEGER CHECK (paused IN (0,1));
ALTER TABLE playback_session ADD COLUMN paused_changed_at INTEGER;
ALTER TABLE playback_session ADD COLUMN station_id BLOB REFERENCES station(id) ON DELETE SET NULL;

CREATE INDEX playback_session_station ON playback_session(station_id);
