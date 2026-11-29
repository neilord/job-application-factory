ALTER TABLE scouted_postings ADD COLUMN first_gone_at TEXT;
ALTER TABLE scouted_postings ADD COLUMN first_http_gone_at TEXT;
ALTER TABLE scouted_postings ADD COLUMN replaced INTEGER NOT NULL DEFAULT 0 CHECK (replaced IN (0, 1));

-- Older key sets also stored application URL aliases. Rebuild URL-derived
-- identities from the saved posting URL and retain explicit employer IDs.
UPDATE scouted_postings
SET identity_keys = (
  SELECT json_group_array(key.value)
  FROM json_each(scouted_postings.identity_keys) AS key
  WHERE key.value LIKE 'identifier:%'
);
