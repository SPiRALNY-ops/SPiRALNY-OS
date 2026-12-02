-- Speed: indexes for the queries the newer screens and ticks run often, so they stay quick as
-- runs, calls and form attempts pile up. Re-runnable and additive.

-- Settings → Automations counts runs per automation by status and finish time; an automation's
-- page lists its latest runs.
create index if not exists automation_runs_automation_idx on spiral.automation_runs (automation_id, status, finished_at desc);
create index if not exists automation_runs_recent_idx on spiral.automation_runs (automation_id, started_at desc);
-- "Only once for each person": any run of this automation for this person, ever.
create index if not exists automation_runs_once_idx on spiral.automation_runs (automation_id, person_id);
-- The calls tick looks for calls still going (a handful at most, among every message ever).
create index if not exists messages_live_calls_idx on spiral.messages (updated_at)
  where channel = 'call' and call_state in ('ringing', 'calling_you', 'calling_them', 'voicemail');
-- Team alerts check the last 10 minutes for the same lead and cell.
create index if not exists messages_alerts_idx on spiral.messages (person_id, to_address, created_at desc) where purpose = 'alert';
