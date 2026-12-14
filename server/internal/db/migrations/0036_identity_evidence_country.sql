-- An evidence row's countries, one row each in their order, in place of
-- the comma-joined column.
CREATE TABLE identity_evidence_country (
  identity_evidence_id BLOB NOT NULL REFERENCES identity_evidence(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  country TEXT NOT NULL,
  PRIMARY KEY (identity_evidence_id, position)
);

WITH RECURSIVE split(id, position, country, rest) AS (
  SELECT id, -1, NULL, country || ',' FROM identity_evidence WHERE country IS NOT NULL
  UNION ALL
  SELECT id, position + 1, substr(rest, 1, instr(rest, ',') - 1), substr(rest, instr(rest, ',') + 1) FROM split WHERE rest != ''
)
INSERT INTO identity_evidence_country (identity_evidence_id, position, country)
SELECT id, row_number() OVER (PARTITION BY id ORDER BY position) - 1, country FROM split WHERE position >= 0 AND country != '';

ALTER TABLE identity_evidence DROP COLUMN country;
