ALTER TABLE job_snapshots ADD COLUMN language TEXT
  CHECK (language GLOB '[a-z][a-z]');
ALTER TABLE job_snapshots ADD COLUMN language_confidence REAL
  CHECK (language_confidence BETWEEN 0 AND 1);

ALTER TABLE screens RENAME TO screens_before_sources;
CREATE TABLE screens (
  job_id INTEGER NOT NULL REFERENCES jobs (id),
  gate TEXT NOT NULL,
  result TEXT NOT NULL,
  evidence TEXT NOT NULL,
  at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'rule' CHECK (source IN ('rule', 'agent')),
  PRIMARY KEY (job_id, at, gate, source)
) STRICT;
INSERT INTO screens (job_id, gate, result, evidence, at)
  SELECT job_id, gate, result, evidence, at FROM screens_before_sources;
DROP TABLE screens_before_sources;

CREATE TABLE agent_screenings (
  job_id INTEGER NOT NULL REFERENCES jobs (id),
  input_hash TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (job_id, input_hash)
) STRICT;
