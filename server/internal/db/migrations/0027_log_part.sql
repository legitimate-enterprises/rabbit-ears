-- A log entry's message as text and references to the objects it names, in
-- order; log_entry.message keeps it as plain text. A part is text, or a
-- reference: a kind, the object's id and its name when logged, empty for an
-- object without one. The object may since be gone.
CREATE TABLE log_part (
  log_entry_id BLOB NOT NULL REFERENCES log_entry(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  text TEXT,
  kind TEXT CHECK (kind IN ('profile','household','device','device_link','library','session','task','conversion','sso_provider','api_key')),
  ref_id BLOB,
  name TEXT,
  PRIMARY KEY (log_entry_id, ordinal),
  CHECK ((text IS NOT NULL AND kind IS NULL AND ref_id IS NULL AND name IS NULL)
    OR (text IS NULL AND kind IS NOT NULL AND ref_id IS NOT NULL AND name IS NOT NULL))
);
