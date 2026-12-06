-- The id a server answers on health, made the first time it is asked for so
-- no row is rewritten here.

ALTER TABLE server_info ADD COLUMN server_id BLOB;
