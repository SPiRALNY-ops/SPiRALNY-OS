-- Retries that wait, and claims that hold: the second bug review's fixes that need a column.
-- Re-runnable.

-- HighLevel files: a failed copy waits before its next try (10 minutes, then an hour) instead of
-- three tries back to back; "Read everything again" gives the ones that gave up another go.
alter table spiral.highlevel_file_queue add column if not exists retry_at timestamptz;
