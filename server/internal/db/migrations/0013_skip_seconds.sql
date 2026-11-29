-- How far a profile's players jump on skip forward and on skip back, each
-- its own. The defaults here are the only ones; a create without them
-- takes these.

ALTER TABLE account ADD COLUMN skip_forward_seconds INTEGER NOT NULL DEFAULT 10 CHECK (skip_forward_seconds IN (10, 20, 30, 60));
ALTER TABLE account ADD COLUMN skip_back_seconds INTEGER NOT NULL DEFAULT 10 CHECK (skip_back_seconds IN (10, 20, 30, 60));
