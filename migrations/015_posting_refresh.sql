ALTER TABLE scouted_postings ADD COLUMN first_gone_at TEXT;
ALTER TABLE scouted_postings ADD COLUMN first_http_gone_at TEXT;
ALTER TABLE scouted_postings ADD COLUMN replaced INTEGER NOT NULL DEFAULT 0 CHECK (replaced IN (0, 1));

-- The earlier posting-scout layouts numbered 013 and 014 were never released.
-- Keep saved identity keys, including genuine posting URL aliases.
