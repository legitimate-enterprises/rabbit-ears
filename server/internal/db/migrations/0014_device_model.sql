-- The model a device's client reports and that client's version, each
-- recorded with last seen. NULL means none was ever reported.

ALTER TABLE device ADD COLUMN model TEXT;
ALTER TABLE device ADD COLUMN app_version TEXT;
