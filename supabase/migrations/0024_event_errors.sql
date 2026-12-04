-- An automation event that fails to be handled is tried again on the next ticks, then set aside with
-- its error, never holding up the events behind it. Re-runnable.
alter table spiral.automation_events add column if not exists attempts integer not null default 0;
alter table spiral.automation_events add column if not exists error text;
