CREATE TABLE boards (
  id INTEGER PRIMARY KEY,
  ats TEXT NOT NULL,
  slug TEXT NOT NULL,
  company TEXT NOT NULL,
  url TEXT NOT NULL,
  added_by TEXT NOT NULL,
  last_fetched_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  UNIQUE (ats, slug),
  UNIQUE (id, ats)
) STRICT;

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  board_id INTEGER NOT NULL,
  ats TEXT NOT NULL,
  ats_job_id TEXT NOT NULL,
  company_norm TEXT NOT NULL,
  title TEXT NOT NULL,
  title_norm TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  url TEXT NOT NULL,
  apply_url TEXT,
  location TEXT,
  work_mode TEXT,
  posted_at TEXT,
  first_seen_at TEXT NOT NULL,
  closed_at TEXT,
  score REAL NOT NULL,
  score_breakdown TEXT NOT NULL CHECK (json_valid(score_breakdown)),
  status TEXT NOT NULL CHECK (status IN ('new','screened','ready','claimed','done','parked')),
  UNIQUE (ats, ats_job_id),
  FOREIGN KEY (board_id, ats) REFERENCES boards (id, ats)
) STRICT;

CREATE INDEX jobs_queue ON jobs (score DESC, first_seen_at, id) WHERE status = 'ready' AND closed_at IS NULL;
CREATE INDEX jobs_fingerprint ON jobs (fingerprint);

CREATE TABLE job_snapshots (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs (id),
  description TEXT NOT NULL,
  source TEXT NOT NULL,
  hash TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  UNIQUE (id, job_id)
) STRICT;

CREATE INDEX snapshots_latest ON job_snapshots (job_id, fetched_at DESC, id DESC);

CREATE TABLE screens (
  job_id INTEGER NOT NULL REFERENCES jobs (id),
  gate TEXT NOT NULL,
  result TEXT NOT NULL,
  evidence TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (job_id, gate, at)
) STRICT;

CREATE TABLE attempts (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs (id),
  worker TEXT NOT NULL,
  claim_token TEXT NOT NULL UNIQUE,
  claimed_at TEXT NOT NULL,
  released_at TEXT,
  status TEXT CHECK (status IN (
    'SUBMITTED', 'SUBMIT_UNCERTAIN', 'ALREADY', 'AWAITING_CODE', 'DRAFTED',
    'BLOCKED', 'MANUAL', 'NEEDS_USER', 'SKIPPED'
  )),
  reason TEXT CHECK (reason IN (
    'FIT', 'COMPANY_LIMIT', 'SPONSORSHIP', 'LANGUAGE', 'LOCATION', 'CLEARANCE',
    'RESIDENCY', 'CLOSED', 'DUPLICATE', 'AI_POLICY', 'SALARY_HISTORY', 'NOT_APPLICATION'
  )),
  snapshot_id INTEGER,
  cv_variant TEXT,
  cv_path TEXT,
  cv_sha256 TEXT,
  confirmation_text TEXT,
  confirmation_url TEXT,
  screenshot_path TEXT,
  submitted_at TEXT,
  click_marker_at TEXT,
  CHECK ((status IS 'SKIPPED') = (reason IS NOT NULL)),
  CHECK ((status IS 'SUBMITTED') = (submitted_at IS NOT NULL)),
  CHECK (status IS NULL OR released_at IS NOT NULL),
  FOREIGN KEY (snapshot_id, job_id) REFERENCES job_snapshots (id, job_id)
) STRICT;

CREATE INDEX attempts_job ON attempts (job_id);
CREATE UNIQUE INDEX attempts_one_active_per_job ON attempts (job_id) WHERE released_at IS NULL;
CREATE INDEX attempts_active_by_age ON attempts (claimed_at, id) WHERE released_at IS NULL;
CREATE INDEX attempts_submitted_at ON attempts (submitted_at) WHERE submitted_at IS NOT NULL;

CREATE TABLE answers (
  attempt_id INTEGER NOT NULL REFERENCES attempts (id),
  ord INTEGER NOT NULL CHECK (ord >= 0),
  question TEXT NOT NULL,
  answer TEXT NOT NULL CHECK (json_valid(answer)),
  field_type TEXT NOT NULL,
  PRIMARY KEY (attempt_id, ord)
) STRICT;

CREATE TABLE company_caps (
  company_norm TEXT PRIMARY KEY,
  reserved INTEGER NOT NULL CHECK (reserved >= 0),
  submitted INTEGER NOT NULL CHECK (submitted >= 0)
) STRICT;

CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload))
) STRICT;
