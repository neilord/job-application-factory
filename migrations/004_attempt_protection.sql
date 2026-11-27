ALTER TABLE attempts ADD COLUMN claim_fingerprint TEXT NOT NULL DEFAULT '';
ALTER TABLE attempts ADD COLUMN needs_rescreen INTEGER NOT NULL DEFAULT 0
  CHECK (needs_rescreen IN (0, 1));
ALTER TABLE attempts ADD COLUMN cv_attachment_path TEXT;
ALTER TABLE attempts ADD COLUMN cv_attachment_pending INTEGER NOT NULL DEFAULT 0
  CHECK (cv_attachment_pending IN (0, 1));

UPDATE jobs
SET company_norm = normalize_company(company_norm),
    fingerprint = job_fingerprint(normalize_company(company_norm), title_norm);

-- Earlier schemas have no historical title at claim time.
UPDATE attempts
SET claim_fingerprint = (SELECT fingerprint FROM jobs WHERE jobs.id = attempts.job_id);

CREATE INDEX attempts_guarded_fingerprint ON attempts (claim_fingerprint)
  WHERE released_at IS NULL OR click_marker_at IS NOT NULL
    OR status IN ('SUBMITTED', 'SUBMIT_UNCERTAIN');

CREATE TEMP TABLE normalized_caps AS
  SELECT normalize_company(company_norm) AS company, SUM(reserved) AS reserved,
         SUM(submitted) AS submitted
  FROM company_caps GROUP BY normalize_company(company_norm);

DELETE FROM company_caps;
INSERT INTO company_caps SELECT company, reserved, submitted FROM normalized_caps;
DROP TABLE normalized_caps;
