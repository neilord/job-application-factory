CREATE TABLE board_postings (
  board_id INTEGER NOT NULL REFERENCES boards (id),
  job_id INTEGER NOT NULL REFERENCES jobs (id),
  PRIMARY KEY (board_id, job_id)
) STRICT;

CREATE INDEX board_postings_by_job ON board_postings (job_id);
