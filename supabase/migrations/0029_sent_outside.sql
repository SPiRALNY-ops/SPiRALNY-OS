-- An email sent as info@ from outside Spiral OS (Gmail itself, or a tool sending through it: HighLevel,
-- a Zap, a mail merge), read back from info@'s Sent. It shows as "from Gmail" whatever its purpose:
-- one with automated mail's marks is stored as 'automated', so it never stands in for the team's
-- answer. Before this, only such mail had no sender, a Gmail provider and purpose 'conversation'.
-- Re-runnable.
alter table spiral.messages add column if not exists sent_outside boolean not null default false;
update spiral.messages set sent_outside = true
 where provider = 'gmail' and direction = 'out' and sender_id is null and purpose = 'conversation' and not sent_outside;
