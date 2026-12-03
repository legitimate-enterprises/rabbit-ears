-- Whether a device asked for its link from the server's own network, which
-- the adult approving it is shown.

ALTER TABLE device_link ADD COLUMN from_home_network INTEGER NOT NULL DEFAULT 0 CHECK (from_home_network IN (0, 1));
