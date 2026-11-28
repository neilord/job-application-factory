-- The required questions the latest `jaf form inspect`, `fill`, or `check`
-- of an attempt's form found unanswered, as a JSON array of
-- { kind, label, selector }. NULL until a form command runs for the attempt.
-- A rehearsal DRAFTED record is refused while the latest list is not empty.
ALTER TABLE attempts ADD COLUMN required_unanswered TEXT;
ALTER TABLE attempts ADD COLUMN form_checked_at TEXT;
