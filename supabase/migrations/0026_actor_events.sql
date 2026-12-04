-- "Try it on a lead" offers the leads you worked on last (your own history lines), so the history
-- is read by who made each change.
create index if not exists lead_events_actor_idx on spiral.lead_events (actor_id, at desc) where actor_id is not null;
