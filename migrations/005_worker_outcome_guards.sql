DROP INDEX attempts_guarded_fingerprint;
CREATE INDEX attempts_guarded_fingerprint ON attempts (claim_fingerprint)
  WHERE released_at IS NULL OR click_marker_at IS NOT NULL
    OR status IN ('SUBMITTED', 'SUBMIT_UNCERTAIN', 'ALREADY');

CREATE INDEX attempts_possible_submission_by_date
  ON attempts (COALESCE(submitted_at, click_marker_at, released_at))
  WHERE released_at IS NOT NULL AND
    (click_marker_at IS NOT NULL OR status IN ('SUBMITTED', 'SUBMIT_UNCERTAIN'));

CREATE INDEX attempts_active_by_worker ON attempts (worker) WHERE released_at IS NULL;
CREATE INDEX jobs_company ON jobs (company_norm);

ALTER TABLE attempts ADD COLUMN worker_session TEXT;
ALTER TABLE attempts ADD COLUMN ats_rate_limited INTEGER NOT NULL DEFAULT 0
  CHECK (ats_rate_limited IN (0, 1));
