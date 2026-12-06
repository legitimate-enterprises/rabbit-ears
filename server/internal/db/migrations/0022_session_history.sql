-- An admin's stop ends a session and keeps it; deleting a device marks it
-- deleted and keeps the device, so the sessions it played stay.
-- end_reason holds a Session.endReason value, unchecked so a value can be
-- added without rebuilding the table.

ALTER TABLE playback_session ADD COLUMN end_reason TEXT;
ALTER TABLE playback_session ADD COLUMN end_message TEXT;
ALTER TABLE device ADD COLUMN deleted_at INTEGER;
