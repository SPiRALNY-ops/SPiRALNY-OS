-- Who sent each WPForms notification, and whether Gmail confirmed it (DKIM/SPF/DMARC for one of
-- FORM_EMAIL_SENDERS). An unconfirmed entry still counts in Analytics but never touches Leads.
-- Null on rows read before this check. Re-runnable and additive.
alter table spiral.form_entries add column if not exists sender text;
alter table spiral.form_entries add column if not exists sender_verified boolean;
