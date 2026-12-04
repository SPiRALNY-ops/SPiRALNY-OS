-- A task can be changed (its words, day, time or who it's for) and moved to another day: one history
-- line each, "task_edited". Re-runnable.
alter table spiral.lead_events drop constraint if exists lead_events_kind_check;
alter table spiral.lead_events add constraint lead_events_kind_check check (kind in (
  'created', 'stage', 'field', 'contact', 'note', 'note_edited', 'note_deleted',
  'task_added', 'task_done', 'task_reopened', 'task_deleted', 'task_edited', 'assigned', 'removed', 'restored',
  'tag_added', 'tag_removed', 'opted_out', 'opted_in', 'message_canceled', 'imported',
  'automation_started', 'automation_ended', 'onboarding'));
