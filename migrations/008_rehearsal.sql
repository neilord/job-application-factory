-- Rehearsal attempts fill the form but never submit. They are excluded from
-- setup milestones and their DRAFTED jobs re-queue when rehearsal ends.
ALTER TABLE attempts ADD COLUMN rehearsal INTEGER NOT NULL DEFAULT 0
  CHECK (rehearsal IN (0, 1));
