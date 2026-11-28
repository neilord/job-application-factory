-- Preserve the setup milestone for jobs already ranked before it was recorded.
INSERT INTO events (at, actor, kind, ref, payload)
SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'rank', 'queue.ranked', CAST(id AS TEXT), '{}'
FROM jobs
WHERE status = 'ready' AND EXISTS (SELECT 1 FROM screens WHERE job_id = jobs.id)
  AND NOT EXISTS (SELECT 1 FROM events WHERE kind = 'queue.ranked')
ORDER BY id
LIMIT 1;
