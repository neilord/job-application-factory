-- The required questions the latest `jaf form inspect`, `fill`, or `check`
-- of each of an attempt's form pages found unanswered, as a JSON object that
-- maps the page URL (without fragment) to an array of
-- { kind, label, selector }. NULL until a form command runs for the attempt.
-- A rehearsal DRAFTED record is refused while any page's latest list is not
-- empty, or while the saved value cannot be read.
ALTER TABLE attempts ADD COLUMN required_unanswered TEXT;
ALTER TABLE attempts ADD COLUMN form_checked_at TEXT;
