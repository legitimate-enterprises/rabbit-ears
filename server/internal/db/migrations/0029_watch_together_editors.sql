-- watch_together says which profile opened it (created_by) and whose action
-- last changed it (modified_by). Rows from before stay NULL.

ALTER TABLE watch_together ADD COLUMN created_by BLOB REFERENCES account(id) ON DELETE SET NULL;
ALTER TABLE watch_together ADD COLUMN modified_by BLOB REFERENCES account(id) ON DELETE SET NULL;
