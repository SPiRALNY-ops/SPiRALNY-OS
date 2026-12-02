-- Leads v2 R7: the cutover. Notes that arrive from Spiral NY's Zaps (repointed from HighLevel to
-- Spiral OS) are kept with their source, like HighLevel's. Re-runnable and additive.
alter table spiral.lead_notes drop constraint if exists lead_notes_source_check;
alter table spiral.lead_notes add constraint lead_notes_source_check check (source in ('highlevel', 'zapier'));
