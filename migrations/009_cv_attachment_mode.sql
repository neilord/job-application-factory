ALTER TABLE attempts ADD COLUMN cv_attachment_mode TEXT
  CHECK (cv_attachment_mode IN ('input', 'uploaded'));

UPDATE attempts SET cv_attachment_mode = 'input' WHERE cv_attachment_path IS NOT NULL;
