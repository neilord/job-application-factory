CREATE TABLE scouted_postings (
  job_id INTEGER PRIMARY KEY REFERENCES jobs (id),
  identity_keys TEXT NOT NULL CHECK (json_valid(identity_keys)),
  valid_through TEXT,
  checked_at TEXT NOT NULL
) STRICT;

CREATE INDEX scouted_postings_checked ON scouted_postings (checked_at, job_id);
