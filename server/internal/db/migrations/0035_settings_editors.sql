-- The server settings, tasks, identity reviews and devices record who
-- created and last changed each; rows from before stay unattributed.

ALTER TABLE server_info ADD COLUMN created_by BLOB REFERENCES account(id) ON DELETE SET NULL;
ALTER TABLE server_info ADD COLUMN modified_by BLOB REFERENCES account(id) ON DELETE SET NULL;
ALTER TABLE task ADD COLUMN created_by BLOB REFERENCES account(id) ON DELETE SET NULL;
ALTER TABLE task ADD COLUMN modified_by BLOB REFERENCES account(id) ON DELETE SET NULL;
ALTER TABLE identity_review ADD COLUMN created_by BLOB REFERENCES account(id) ON DELETE SET NULL;
ALTER TABLE identity_review ADD COLUMN modified_by BLOB REFERENCES account(id) ON DELETE SET NULL;
ALTER TABLE device ADD COLUMN created_by BLOB REFERENCES account(id) ON DELETE SET NULL;
ALTER TABLE device ADD COLUMN modified_by BLOB REFERENCES account(id) ON DELETE SET NULL;
