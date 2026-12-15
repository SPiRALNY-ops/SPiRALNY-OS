-- "Who's been through it" on an automation's page: its runs newest first, one group at a time
-- (in progress, reached the goal, went through every step, stopped, failed), and the count of each.
create index if not exists automation_runs_automation_idx on spiral.automation_runs (automation_id, started_at desc);
