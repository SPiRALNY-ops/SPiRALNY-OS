-- Plans named only by their package: the no-splits sign-up page sells "Platinum No Commission
-- Splits - $498.16" (no "100" in it), so those sign-ups had no plan. Fills the plan from the form
-- entries for people who have none yet and whose plan nobody set by hand. Re-runnable: it only ever
-- fills a blank. The CASE is lib/plans.ts planCaseSql("e.plan"); a test keeps the two the same.

update spiral.people p
   set plan = x.plan
  from (
    select distinct on (person_id) person_id, plan
      from (
        select fe.person_id, fe.entry_type, fe.received_at,
               case
    when lower(btrim(e.plan)) ~ '^0*1(\.0+)?$' then '100%'
    when lower(btrim(e.plan)) ~ '^0*\.90*$' then '90%'
    when lower(btrim(e.plan)) ~ '100\s*%' then '100%'
    when lower(btrim(e.plan)) ~ '(^|[^0-9])90\s*%' then '90%'
    when lower(btrim(e.plan)) ~ 'platinum|no (commission )?splits?' then '100%'
    when strpos(lower(btrim(e.plan)), 'premium') > 0 then '90%'
    when strpos(lower(btrim(e.plan)), '100') > 0 then '100%'
    when strpos(lower(btrim(e.plan)), '90') > 0 then '90%'
    when strpos(lower(btrim(e.plan)), 'referral') > 0 then 'Referral'
    when strpos(lower(btrim(e.plan)), 'park') > 0 then 'Park Your License'
  end as plan
          from spiral.form_entries fe
          cross join lateral (select fe.plan) e
         where fe.person_id is not null
      ) entries
     where plan is not null
     order by person_id, (entry_type = 'complete') desc, received_at desc
  ) x
 where x.person_id = p.id
   and p.plan is null
   and not ('plan' = any (p.edited_fields));
