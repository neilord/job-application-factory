-- Keep the constrained skip codes in attempts.reason.
ALTER TABLE attempts ADD COLUMN record_reason TEXT;
