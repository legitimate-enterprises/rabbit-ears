-- Requests are server settings: off until an admin turns them on, and
-- approved by hand until one chooses automatic approval.

ALTER TABLE server_info ADD COLUMN requests_enabled INTEGER NOT NULL DEFAULT 0 CHECK (requests_enabled IN (0, 1));
ALTER TABLE server_info ADD COLUMN requests_auto_approve INTEGER NOT NULL DEFAULT 0 CHECK (requests_auto_approve IN (0, 1));
