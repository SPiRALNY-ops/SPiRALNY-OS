-- Leads v2 R6: the visual automation builder. Automations made in Spiral OS (not only the code's
-- library), folders, a draft being edited beside the published version, and a mark that a person
-- changed a library automation (from then on the code's library no longer updates it).
-- Re-runnable and additive.

alter table spiral.automations add column if not exists source text not null default 'library';
alter table spiral.automations drop constraint if exists automations_source_check;
alter table spiral.automations add constraint automations_source_check check (source in ('library', 'custom'));
alter table spiral.automations add column if not exists folder text check (folder is null or length(btrim(folder)) between 1 and 60);
-- {name, description, folder, definition}: what someone is editing, not yet published.
alter table spiral.automations add column if not exists draft jsonb;
alter table spiral.automations add column if not exists draft_updated_at timestamptz;
alter table spiral.automations add column if not exists draft_updated_by uuid;
-- Set the first time a person publishes a change to a library automation.
alter table spiral.automations add column if not exists customized_at timestamptz;
alter table spiral.automations add column if not exists archived_at timestamptz;
alter table spiral.automations add column if not exists created_by uuid;
