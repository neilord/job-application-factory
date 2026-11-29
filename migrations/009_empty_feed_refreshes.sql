-- Track consecutive successful empty XML refreshes for closure confirmation.
ALTER TABLE boards ADD COLUMN empty_refreshes INTEGER NOT NULL DEFAULT 0
  CHECK (empty_refreshes >= 0);
