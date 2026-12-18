/**
 * The cutover, step by step: everything that must be true before Spiral NY cancels HighLevel, in
 * order. Where Spiral OS can tell for itself (a connection set up, a switch on, the contact form in
 * use) it says so; steps done outside Spiral OS (a Zap repointed, numbers moved, DNS) are ticked by
 * a person, with who and when. Nothing here changes anything else.
 */
import type { Db } from "@/lib/db/types";
import { readMarker } from "@/lib/sync/lease";
import { hasPostalAddress, readSettings } from "@/lib/messaging/settings";
import { displayName } from "@/lib/leads/format";

type Tx = Pick<Db, "query">;

export type Signals = {
  appUrl: string | null;
  mailbox: boolean;
  texts: boolean;
  calls: boolean;
  calendar: boolean;
  googleAccounts: boolean;
  wordpress: boolean;
  storage: "supabase" | "local" | null;
  zapier: boolean;
  modes: { email: string; sms: string };
  production: boolean;
};

export type Ticks = Record<string, { at: string; by: string }>;
export type CutoverState = { ticks: Ticks; lastHighLevelMarketing: string | null };

export type Item = {
  id: string;
  title: string;
  detail: string;
  /** auto: Spiral OS can tell; manual: a person ticks it. */
  how: "auto" | "manual";
  done: boolean;
  /** For auto items: what Spiral OS sees. For ticked ones: who and when. */
  note: string | null;
  /** The technical how, for OpsLabs (shown behind a "?"). */
  tech?: string;
};
export type Stage = { title: string; intro: string; items: Item[] };

const KEY = "cutover";

export async function readCutover(db: Tx): Promise<CutoverState> {
  const [row] = await db.query<{ value: CutoverState }>("select value from spiral.settings where key = $1", [KEY]);
  return { ticks: row?.value?.ticks ?? {}, lastHighLevelMarketing: row?.value?.lastHighLevelMarketing ?? null };
}

/**
 * Changes the checklist as it is now: the row is locked while the change is made, so two people
 * ticking different steps at the same moment both keep their tick.
 */
export async function updateCutover(db: Db, actorId: string, change: (state: CutoverState) => CutoverState): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query("insert into spiral.settings (key, value) values ($1, '{}'::jsonb) on conflict (key) do nothing", [KEY]);
    await tx.query("select 1 from spiral.settings where key = $1 for update", [KEY]);
    await writeCutover(tx, change(await readCutover(tx)), actorId);
  });
}

export async function writeCutover(db: Tx, state: CutoverState, actorId: string): Promise<void> {
  await db.query(
    `insert into spiral.settings (key, value, updated_at, updated_by) values ($1, $2::jsonb, now(), $3)
     on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
    [KEY, JSON.stringify(state), actorId],
  );
}

/** The manual steps a person can tick (an id not on this list is refused). */
export const MANUAL_IDS = [
  "hl_email_paused",
  "zaps_repointed",
  "wpforms_emails",
  "numbers_moved",
  "tollfree_filed",
  "a2p_approved",
  "final_import",
  "archive_saved",
  "mail_domains",
  "hl_google_revoked",
  "hl_canceled",
] as const;
export type ManualId = (typeof MANUAL_IDS)[number];

/** The change check runs every 10 minutes; past this, it has stopped. */
const CHECK_STALE_MS = 30 * 60_000;
const moment = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" });
/** A sending mode in the words Settings → Sending uses: Off, Test mode, On. */
const modeWords = (mode: string) => (mode === "live" ? "On" : mode === "allowlist" ? "in Test mode" : "Off");

export async function cutoverStages(db: Tx, s: Signals, state: CutoverState): Promise<Stage[]> {
  const [facts] = await db.query<{
    testing_since: Date | string | null;
    live: number;
    testing: number;
    contact_entries: number;
    zapier_seen: Date | string | null;
    hl_last_check: Date | string | null;
    welcome_on: boolean;
  }>(
    `select (select min(mode_changed_at) from spiral.automations where mode = 'test' and archived_at is null) as testing_since,
            (select count(*)::int from spiral.automations where mode = 'on' and archived_at is null) as live,
            (select count(*)::int from spiral.automations where mode = 'test' and archived_at is null) as testing,
            (select count(*)::int from spiral.form_submissions e join spiral.forms f on f.id = e.form_id where f.kind = 'contact' and e.created_at > now() - interval '30 days') as contact_entries,
            (select max(at) from spiral.lead_events where kind = 'tag_added' and data->>'via' = 'Zapier') as zapier_seen,
            (select max(finished_at) from spiral.highlevel_runs where kind = 'changes' and status = 'done') as hl_last_check,
            exists (select 1 from spiral.automations where key = 'signup_welcome' and mode = 'on') as welcome_on`,
  );
  const [mailRead, calendarToken, changesSince, sending] = await Promise.all([
    readMarker(db, "gmail_import_at"),
    readMarker(db, "calendar_sync_token"),
    readMarker(db, "highlevel_changes_since"),
    readSettings(db),
  ]);
  const ownDomain = Boolean(s.appUrl && /^https:\/\/[^/]*spiralny\.com(\/|$)/.test(s.appUrl));
  const tick = (id: ManualId, title: string, detail: string, tech?: string): Item => {
    const t = state.ticks[id];
    return { id, title, detail, how: "manual", done: Boolean(t), note: t ? `Ticked by ${t.by}, ${day(t.at)}.` : null, ...(tech ? { tech } : {}) };
  };
  const auto = (id: string, title: string, detail: string, done: boolean, note: string | null, tech?: string): Item => ({
    id,
    title,
    detail,
    how: "auto",
    done,
    note,
    ...(tech ? { tech } : {}),
  });
  // One source with Settings → Bringing leads over: the last finished change check.
  const lastCheck = facts.hl_last_check ? new Date(facts.hl_last_check).toISOString() : null;
  const checkFresh = Boolean(lastCheck && Date.now() - new Date(lastCheck).getTime() < CHECK_STALE_MS);
  const testingDays = facts.testing_since ? Math.floor((Date.now() - new Date(facts.testing_since).getTime()) / 86_400_000) : 0;
  const cancelFrom = state.lastHighLevelMarketing ? new Date(new Date(state.lastHighLevelMarketing).getTime() + 30 * 86_400_000).toISOString() : null;

  return [
    {
      title: "Everything connected",
      intro: "Each part of Spiral OS that takes over from HighLevel, set up on the live server.",
      items: [
        auto("own_address", "Spiral OS on Spiral NY's own address", "Links in emails, forms and unsubscribe pages use it.", ownDomain, s.appUrl ? `Now: ${s.appUrl}` : "Not set yet: OpsLabs sets it where Spiral OS is hosted."),
        auto("email", "Email as info@spiralny.com", "Sends and reads replies through Spiral NY's Google Workspace.", s.mailbox, mailRead ? `Replies last read ${day(mailRead)}.` : s.mailbox ? "Connected; no replies read yet." : null),
        auto(
          "postal_address",
          "Spiral NY's postal address",
          "On every automated email, as US law (CAN-SPAM) requires. Email and automations that email can't go On without it.",
          hasPostalAddress(sending),
          hasPostalAddress(sending) ? `Now: ${sending.companyAddress.trim()}` : "Not added yet: Settings, Sending, Postal address.",
        ),
        // Only the connection can be seen from here; the numbers and the texting registration are ticked in step 3.
        auto(
          "texts",
          "Spiral NY's Twilio account connected",
          "Texts in and out, and STOP replies, go through it once the numbers move and texting is approved (step 3).",
          s.texts,
          null,
          "Twilio's Messaging Service, with its incoming and status webhooks pointed at Spiral OS.",
        ),
        auto("calls", "Calls through Spiral NY's Twilio number", "Calls to Spiral NY's number ring through Spiral OS.", s.calls, null, "The number's “A call comes in” webhook points at Spiral OS."),
        auto("calendar", "Marcel's calendar", "Meetings with leads become appointments and reminders.", s.calendar && Boolean(calendarToken), s.calendar && !calendarToken ? "Connected; not read yet." : null),
        auto("google_accounts", "Google accounts for new agents", "Onboarding makes them once someone approves.", s.googleAccounts, null),
        auto("wordpress", "SPiRALNY Cloud logins", "Onboarding makes them on spiralny.com.", s.wordpress, null),
        auto("storage", "File storage", "Photos, recordings and voicemails kept by Spiral OS.", s.production ? s.storage === "supabase" : s.storage !== null, s.storage === "local" ? "On this computer (a test copy)." : null),
        auto("zapier", "Zapier connected", "So the Zaps sent to Spiral OS are accepted.", s.zapier, facts.zapier_seen ? `A Zap last arrived ${day(new Date(facts.zapier_seen).toISOString())}.` : null, "ZAPIER_SECRET set where Spiral OS is hosted."),
      ],
    },
    {
      title: "Side by side",
      intro: "Spiral OS runs beside HighLevel for about a week: automations in Test record what they'd send, and HighLevel's changes keep coming across.",
      items: [
        auto(
          "testing",
          "Automations in Test for about a week",
          "Compare below what HighLevel sent with what Spiral OS would have.",
          facts.testing + facts.live > 0 && (testingDays >= 7 || facts.live > 0),
          facts.testing ? `${facts.testing} in Test since ${day(new Date(facts.testing_since!).toISOString())} (${testingDays} ${testingDays === 1 ? "day" : "days"}).` : facts.live ? `${facts.live === 1 ? "1 automation" : `${facts.live} automations`} On.` : "None in Test yet.",
        ),
        auto(
          "changes",
          "HighLevel's changes still coming across",
          "New contacts, messages and opt-outs from HighLevel every 10 minutes.",
          Boolean(changesSince) && checkFresh,
          lastCheck
            ? checkFresh
              ? `Last checked ${moment(lastCheck)}.`
              : `Last checked ${moment(lastCheck)}, over 30 minutes ago: the check may have stopped.`
            : changesSince
              ? "No check has run yet."
              : "Starts once the leads are brought over.",
        ),
      ],
    },
    {
      title: "Turning Spiral OS on",
      intro: "In this order. Email is switched On the moment HighLevel's email workflows are paused, so nobody gets two of anything.",
      items: [
        tick("hl_email_paused", "HighLevel's email workflows paused", "In HighLevel, by whoever runs it (OpsLabs only reads HighLevel)."),
        auto(
          "email_live",
          "Spiral OS email switched On",
          "Settings, Sending; then the automations that were in Test switched On.",
          s.modes.email === "live" && facts.live > 0,
          `Email is ${modeWords(s.modes.email)}, and ${facts.live === 0 ? "no automations are" : facts.live === 1 ? "1 automation is" : `${facts.live} automations are`} On.`,
        ),
        auto("contact_form", "The website's contact form is Spiral OS's", "The embed code from Settings, Forms, on spiralny.com/contact/.", facts.contact_entries > 0, `${facts.contact_entries} sent through Spiral OS in the last 30 days.`),
        auto("welcome_links", "Welcome links come from Spiral OS", "With the welcome email automation On, each agent gets their own single-use link.", facts.welcome_on, null),
        tick(
          "zaps_repointed",
          "Zaps repointed to Spiral OS",
          "Calendly, Cal.com, the WPForms programs, Stripe and the abandoned-leads sheet send to Spiral OS instead of HighLevel.",
          "Each Zap's HighLevel step becomes Webhooks by Zapier, to /api/webhooks/zapier/contact with the shared secret.",
        ),
        tick("wpforms_emails", "Every WPForms form also sends the “Spiral OS entry” email", "That's how sign-ups reach Spiral OS."),
        tick(
          "numbers_moved",
          "The three numbers moved to Spiral NY's Twilio",
          "Through HighLevel Support. OpsLabs points texts and calls at Spiral OS first.",
          "The texts and calls webhooks are set on each number before it's ported.",
        ),
        tick("tollfree_filed", "Toll-free verification filed for the 855 and 888 numbers", "Once they're in Twilio."),
        tick("a2p_approved", "Texting registration (A2P) approved", "Then Settings, Sending: texts switched On."),
        auto("sms_live", "Spiral OS texts switched On", "Only after the registration is approved.", s.modes.sms === "live", `Texts are ${modeWords(s.modes.sms)}.`),
      ],
    },
    {
      title: "Before canceling HighLevel",
      intro: "HighLevel deletes its numbers 14 days after it's canceled, so they must have moved first.",
      items: [
        tick("final_import", "A last “Read everything again” from HighLevel", "Settings, Bringing leads over: brings across anything still missing."),
        tick("archive_saved", "The archive of every HighLevel contact saved", "The CSV download in Settings, kept by Spiral NY."),
        tick(
          "mail_domains",
          "HighLevel's old email domains moved to Google",
          "mail.spiralnewyork.com, info.spiralny.com and email.spiralnyrealestate.com.",
          "Their Mailgun DNS records removed, so nothing else can send as them.",
        ),
        auto(
          "marketing_wait",
          "30 days since HighLevel's last marketing email",
          "People must be able to unsubscribe from it for 30 days (CAN-SPAM); its opt-outs keep coming across until then.",
          Boolean(cancelFrom && Date.parse(cancelFrom) <= Date.now()),
          state.lastHighLevelMarketing ? `Last sent ${day(state.lastHighLevelMarketing)}: cancel no earlier than ${day(cancelFrom!)}.` : "Enter the date of the last one below.",
        ),
        tick("hl_google_revoked", "HighLevel's access to Spiral NY's Google removed", "In Google Workspace, by an admin."),
        tick("hl_canceled", "HighLevel canceled", "By Spiral NY, last of all."),
      ],
    },
  ];
}

export type SideBySide = { since: string; rows: { personId: string; name: string; highLevel: string[]; spiral: string[] }[]; highLevelTotal: number; spiralTotal: number };

/** The last 7 days: what HighLevel's workflows sent each lead, beside what Spiral OS's Test runs would have. */
export async function sideBySide(db: Tx): Promise<SideBySide> {
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const rows = await db.query<{ person_id: string; full_name: string | null; email: string | null; phone: string | null; hl: string[] | null; spiral: string[] | null }>(
    `with hl as (
       select person_id, array_agg(coalesce(subject, left(body_text, 80)) order by coalesce(sent_at, created_at)) as items
         from spiral.messages where provider = 'highlevel' and direction = 'out' and purpose = 'automated' and coalesce(sent_at, created_at) > $1 group by person_id),
     so as (
       select r.person_id, array_agg(l.detail order by l.at) as items
         from spiral.automation_run_log l join spiral.automation_runs r on r.id = l.run_id
        where l.kind = 'would_send' and l.at > $1 group by r.person_id)
     select p.id as person_id, p.full_name, p.email, p.phone, hl.items as hl, so.items as spiral
       from spiral.people p left join hl on hl.person_id = p.id left join so on so.person_id = p.id
      where hl.person_id is not null or so.person_id is not null
      order by greatest(coalesce(array_length(hl.items, 1), 0), coalesce(array_length(so.items, 1), 0)) desc, p.full_name
      limit 50`,
    [since],
  );
  // Names typed in capitals in HighLevel read as names (`displayName`), as on the board.
  const out = rows.map((r) => ({ personId: r.person_id, name: displayName(r), highLevel: r.hl ?? [], spiral: r.spiral ?? [] }));
  return { since, rows: out, highLevelTotal: out.reduce((n, r) => n + r.highLevel.length, 0), spiralTotal: out.reduce((n, r) => n + r.spiral.length, 0) };
}
