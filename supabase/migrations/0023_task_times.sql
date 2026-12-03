-- A task's time of day ("call back tomorrow at 4"), on New York's clock, beside its day (due_on).
-- None means any time that day. Re-runnable.
alter table spiral.lead_tasks add column if not exists due_time time;
