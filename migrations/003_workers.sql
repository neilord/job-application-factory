CREATE TABLE ats_holds (
  ats TEXT PRIMARY KEY,
  until_at TEXT NOT NULL
) STRICT;

CREATE INDEX attempts_worker_outcomes ON attempts (status, released_at)
  WHERE status IN ('BLOCKED', 'AWAITING_CODE');
