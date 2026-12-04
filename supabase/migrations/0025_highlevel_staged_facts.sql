-- A full read of HighLevel gathers each contact's facts here and swaps them in only once its
-- signals are all read, so a full read that's stopped (or fails) part-way never leaves the change
-- checks with empty facts. Re-runnable.
alter table spiral.highlevel_contacts add column if not exists facts_next jsonb;
