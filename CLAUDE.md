# Spiral OS

Spiral OS is the operating system OpsLabs is building for **Spiral NY** (owner: Marcel Bellucci), following the
"Spiral OS Plan of Action" (19 Nov 2026): 10 tools, 20 integrations, one record per person. Build order: Step 1
See everything → Step 2 Onboarding → Step 3 AI calls → Step 4 Georgia and documents. Live tools: **Analytics**
(Marcel), **Leads** (the team's board) and **Onboarding** (new agents' set-up). Leads v2 replaces GoHighLevel so Spiral NY can cancel it: R1 sending
and conversations (email via Google Workspace as info@, texts via Twilio) · R2 HighLevel import (read-only) ·
R3 automation engine · R4 calendar, forms, onboarding · R5 calls · R6 visual workflow builder · R7 cutover.
Conversations live only on each lead's page. The Inbox tool (coming soon) is for a future Instantly inbox manager:
don't build it until asked (user's call, 2026-12-03).

@AGENTS.md

## Ground rules
- **Built from scratch.** Do not look into, copy from, or borrow patterns from other client projects in
  `~/Desktop/Code`. References: the plan PDF, spiralny.com, OpsLabs' opslabs-stats site, official docs.
- **Brand only from spiralny.com**: SPiRALNY lion logo and icon (`public/brand/`), Work Sans, orange `#f26033`,
  charcoal `#252526`. Buttons are charcoal (white on orange is only ~3.2:1); orange is the accent.
- **Client-facing instructions** (access requests, setup steps) must come from official help pages, never memory.
- **Sample data is always labelled.** A source with no successful sync shows sample numbers with a "Sample data"
  badge. Never mix real and sample numbers in one section.
- **Charts follow the dataviz skill**: categorical colours in fixed order (validated; see `app/globals.css`),
  no dual axes, legend for ≥2 series, every chart has a table view, text never wears the series colour.

## Design (Analytics sets the pattern)
- spiralny.com's own vernacular: charcoal `#252526` bar with the logo (our sidebar / phone header), bold
  Work Sans headings with the thick orange rule (`.brand-underline`), pill buttons, `#f4f4f4` canvas,
  `#666666` secondary text. Colours were counted from the site's stylesheet; don't invent new brand colours.
- One bold moment per page: the charcoal hero band (one hero figure ≥48px + a tall segmented bar).
  Everything else is quiet: one number strip with hairline dividers and sparklines, then chapters headed
  with the orange rule. Avoid identical card grids, ALL-CAPS labels and `A · B` meta strings.
- Lead-source stacking order is google → referral → cold_email → unknown (validated: aqua beside grey
  fails colour-blind separation). Inside the charcoal band, series use their dark-surface steps (`.hero-band`).
- Big numbers use proportional figures; `.tabular` only for aligned columns.
- Phones are first-class: no table ever scrolls sideways on a phone. Below `sm` every table is a list (name and
  note left, the figure the list is sorted by on the right, the other figures in one plain line under it, a
  `SortSelect` instead of column headers; a chart's table view too, `PhoneRows`); Pages and Campaigns stay lists until `xl`, where all columns fit.
  Partial weeks and months say so under their tick ("so far", "from 19th", `bucketNote`/`monthNote`); axis text is
  `--muted-foreground` (`--chart-muted` is 3.6:1 on white), y-axes `width="auto"`.
  KPI and `Stat` figures become rows on phones (`STAT_GRID`); four/five columns only from `xl`. The "?" is a
  popover (`InfoTip`: tap on phones, hover with a mouse; its `label` is the bare name, it adds "About" itself);
  `TipLabel` keeps it on the label's last line.
  Sideways-scrolling rows (chips, chapter links) fade at the hidden edge (`useEdgeFade`). Check 360, 390, 768,
  1024, 1280, 1440, 1470 and 2560 wide for sideways overflow before shipping (the team works on a 1470 MacBook and
  a 2560×872 ultrawide, often in dark mode: look at both).
- Accessibility (Lighthouse/axe 100 in light and dark): text ≥4.5:1, so never fade muted text with `opacity`;
  tap targets ≥24px (`InfoTip` is 24px drawn as 16px). The only accepted Lighthouse failure is SEO
  "blocked from indexing" (every page is `noindex`; `app/robots.ts` keeps pages crawlable so crawlers see it).
- Every section says its finding in one plain sentence (computed), explains terms behind a "?" (`InfoTip`),
  and states its source and caveats in the footer. One-hue ranked bars use `--chart-slate` (site slate).
- Honesty rules: no comparison when a source has no data for the whole previous period ("No earlier data");
  days a source hasn't reported or recorded are gaps, never zeros; partial first/last months are labelled;
  rates use a denominator that means what it says (Instantly's "contacted" is a daily sum, so rates use
  emails sent; "new people emailed" is the unique count). Columns with no data yet are hidden, with a note.
  A source that starts recording inside the period says "Counted since <day>" (`Kpi.since`); one that stops before the
  period's end (Search Console reports 2–3 days late; any source at its last sync, `coverageEnd`) is compared over the
  same days, the period before cut by as many (`reportedWindow`), and says "Through <day>"; nothing reported in the
  period is "—", never 0; the banner says when sources were last updated once they're over 2 days old (`STALE_DAYS`). Finding
  sentences name ties as shown (0.5% and 0.5% are a tie), and a "best rate" needs ≥100 emails sent behind it.
- Attribution: "lead_sheet" and "unknown" are both "not known yet"; Instantly re-labels either as cold email
  when the person was in a campaign and emailed before they first appeared. Campaign columns count only
  cold-email people, so they never exceed the funnel.
- Client hand-outs (user guide PDF, logins) live in gitignored `deliverables/`; the repo is public.

## Design for the working tools (Leads, a lead, Settings, Onboarding; Analytics keeps its own look)
- Calm and compact; the work itself is the bold thing (the board, the conversation). No hero band, no stat tiles.
  Page title: `PageHeader` (`components/shell/page-header.tsx`: 24px bold with the orange rule, at most one plain
  line under it, more behind its "?", actions on the right, an optional `toolbar` beside the title on wide screens).
  The orange rule is on the page title only.
- Orange is only an accent: the current nav item's marker, the chosen tab's underline (`UnderlineTabs`), the focus
  ring, the unread dot and count. Buttons are charcoal or outlined pills. Choices of 2–3 (Board/List, Text/Email,
  Off/Test/On) are `Segmented` (`components/ui/segmented.tsx`, a radiogroup). A short list to pick from (filters, Add
  lead, a task's "For", an automation's folder via `FolderPicker`) is `ChoiceSelect` (`components/ui/choice-select.tsx`,
  Radix Select; "" is a normal choice, read back from a form with `choiceValue`); long plain lists (hours, states in
  Settings) stay native selects. The automation builder's change bar and tabs stay pinned while the page scrolls.
- One surface per area (`rounded-2xl border bg-card`) with dividers inside, never cards in cards; hairlines, not
  shadows (shadows only on menus, dialogs and a floating save bar). Sentence case; explanations behind "?".
- Use the width: no centred narrow columns on a wide screen. Settings pages are `Section` (title, one line, actions)
  then `Panel`s (`components/settings/section.tsx`: a header, then rows divided by hairlines; `SettingRow` = name and
  a short line on the left, the control on the right; `PANELS` puts two side by side from `2xl`; `SaveBar`); long
  lists of panels flow into two columns from `2xl` (`2xl:columns-2`). `3xl` (1800px, `app/globals.css`) is the
  ultrawide step: six board columns, wider lead and builder columns. Never `min-[…]:` beside `lg:`/`xl:` on the same
  property: Tailwind writes arbitrary breakpoints first, so the named one wins.
- Sidebar (232px): a one-row logo (`BrandLogo`), Find (⌘K or "/", shown only with a mouse or trackpad; `components/shell/quick-find.tsx`: leads and pages; a name that starts
  with the words first, never a nameless lead first; Enter waits for the answer to the words typed, never opening an
  older search's lead),
  live tools first (Leads with its unread count), the plan's later tools folded under "Coming soon",
  Settings at the bottom (straight to Sending for Marcel/OpsLabs, to "Alerts and signature" for the team), then
  the person's menu (`user-button.tsx`: the look, alerts and signature, Sign out; never a one-click Sign out).
  From `lg` it folds to a 64px rail of icons (`components/shell/rail-toggle.tsx`: the choice in localStorage and on
  `<html data-rail>`, put back before the first paint by `RAIL_SCRIPT`; with no choice yet a window under 1440 starts
  folded; style it with the `rail:` variant, always as `lg:rail:…`; labels become `lg:rail:sr-only`, tooltips show
  only when folded). Phones: the same in a sheet, Find first. Unknown addresses: `app/not-found.tsx` and
  `app/(os)/not-found.tsx`; Leads (and a lead's page, with "Back to Leads"), Analytics, Settings and Onboarding have an `error.tsx`, and `app/(os)/error.tsx`,
  `app/error.tsx` and `app/global-error.tsx` catch the rest (`components/shell/went-wrong.tsx`). A page with unsaved
  work (the builder, a newsletter, the form editor, Settings' You, Sending and Calls) uses `useUnsavedChanges(dirty)` + `LeaveDialog` (`components/shell/unsaved-changes.tsx`:
  Back, links, reload and `setLeaveGuard` from `components/shell/leave-guard.ts`); what navigates in code (Find, Sign out)
  goes through `leave()`, so it asks too. A sticky change bar carries `data-change-bar`, which lifts toasts above it.
- Lists are rows on one surface, two lines tall at most; a row's own actions show quietly (muted icons), a chevron when
  the whole row opens something; only a card's or a value's extra (Move to…, the pencil) waits for hover (always shown
  on touch screens: `[@media(hover:hover)]:opacity-0` + `group-hover`). A switch that acts
  at once (Off/Test/On for an automation or for sending) saves on its own and asks before On; everything else on a
  Settings page waits for `SaveBar` (left-aligned, under where the panels start). Stage markers: `STAGE_MARKS`
  (each a dot's style: New is a hollow `--chart-slate` ring, never the unread orange; filled for the other stages,
  Signed and Not interested too; `STAGE_COLORS` stays the validated open-stage series). Orange is never a fill: the
  board's drop target is a dashed ink line, the builder's start card and step icons are muted/charcoal.

## Stack
Next.js 16 (App Router, `cacheComponents` on) · React 19 · TypeScript · Tailwind v4 · shadcn/ui (Radix) ·
recharts · zod · Supabase (Postgres + Auth) · vitest · Railway (Dockerfile; service settings live on Railway).

This Next.js version differs from older ones — read `node_modules/next/dist/docs/` before writing Next code.
With Cache Components: anything that reads cookies, search params or the database must sit inside `<Suspense>`;
`dynamicParams` and `runtime` segment configs are not allowed; middleware is `proxy.ts`.

## Layout
- `app/(os)/` — the signed-in shell (sidebar with all 10 tools) and pages. `app/(os)/[tool]` = coming-soon tools.
- Analytics (v3) is an Overview plus four deep pages: `app/(os)/analytics/{page,leads,search,website,cold-email}`.
  `layout.tsx` is static (title only); `analytics-route.tsx` does access (`lib/analytics/access.ts`, on every page
  and in `/api/analytics/item`), the cached render per page+range+day+version, and mounts `DetailPanel`.
  `RangeFrame` is the one sticky row: page tabs (period kept in `?range`) and the period picker; old `#search`-style
  hashes redirect to their tab. Detail panels open with `openItem()` (history.pushState `?item=page:/x/` or
  `search:…`; Back closes) and load from `/api/analytics/item` (zod-checked, 401 not redirect, `cachedItem`).
- Leads: `app/(os)/leads/` — `page.tsx` (board or list, state in the address via `lib/leads/params.ts`: view,
  filters, search, sort, `?tag=` (by name, any case; Settings → Tags links each count here), and `?show=`
  waiting/unread/due) and `[id]/page.tsx` (a lead's own page; there is no sheet
  over the board). Read ids with `leadIdFrom()`. Every Leads read awaits `connection()` first and
  is never cached (several people edit at once); `actions.ts` checks the user and zod-parses input in every
  action, runs `lib/leads/mutations.ts` (one transaction + one `lead_events` history line each), and ends with
  `refresh()`. Client wrappers (`components/leads/use-lead-action.ts`) show `{ ok: false, error }` as a toast,
  and "Spiral OS was just updated" when an action ID is from an older deploy (`deploymentId` in next.config.ts).
  The board (`leads-frame.tsx`): one header row (title; Board/List and the attention chips in the `PageHeader`
  toolbar; search, Filters, Add lead on the right), the three attention chips
  from `lib/leads/attention.ts` (waiting = New with no first contact since `leads_live_at`; unread = their messages
  nobody opened; reply = their last word is unanswered (`NEEDS_REPLY`: an email or text, or a missed call; a call of
  ours counts as an answer only if they picked up; ⋯ "No reply needed" clears it); due = leads with an open task due
  today or earlier (counted as leads, like the other chips; a time already past today is late); a chip with nothing hides; short labels below 3xl (the words not shown are display:none, so a chip's name is
  what it shows, the full sentence its tooltip; no sr-only text inside the scrolling row: it widened phones); the search is narrow below 3xl so four chips fit; on phones Board/List
  sits beside the search). Cards show
  the name (all-capitals names shown in title case, `unshout`, never saved; the same wherever a lead's name is listed:
  the cutover's side by side, opt-outs, onboarding, team alerts; initials skip a credential or suffix, "CBR", "Jr"), an unread
  dot, the last message (`LAST_MESSAGE_JOINS`: emails, texts and calls, not alerts, tests, held or auto-replies;
  a person's own message before an automated one; calls in words like "Missed call") with who sent it (`by`: "You", a
  teammate's first name; an automation's message has a lightning mark and shows its email subject, never its
  greeting) and its age, then days in stage (only when `stageKnown`: an
  imported lead's stage date is the import, so it shows nothing until someone moves it), the next task and the
  assignee. A stage with nobody in it (or nobody a search found) is a narrow 10.5rem column; column widths never change
  while a card is dragged ("Drop here" shows inside them), and long stage names wrap. A search or filter that finds nobody says so (`no-matches.tsx`), never six empty columns; on phones it opens
  the first stage with matches and lists only those stages. Signed and Not interested put unread rows first (above
  the 6-row cut) with the dot and initials. The board
  fills the screen and each column scrolls (Signed and Not interested share the fifth column, 6 rows each, below
  `3xl` and get a full column each from it; under a search, filter or chip they show all that's loaded and an empty one
  steps aside, back while a card is dragged: `CLOSED_COLUMN_CARDS` = 30 loaded; `@dnd-kit/core` from `xl`; one stage at
  a time below; "Move to…" is the
  keyboard and phone way, and a card moved with it keeps the focus in its new stage; optimistic moves with Undo;
  `moveStage` refuses if someone moved the card first). The keyboard on the wide board: one Tab stop per stage (the card
  last focused there), the arrow keys between cards and stages as they're drawn, Home/End (`neighbour` in `board.tsx`). The
  query picks the shown ids first, then joins last message and unread for those only. The list (`lead-list.tsx`) is
  a fixed-column table from `xl` (plan, source and state from `2xl`; those, next task and assignee only when any row
  has them; every row two lines tall), a list below (two lines from `md`: name, stage and the sorted figure, then the
  last message, next task and assignee; "Came in" days have no weekday, `dayLabel(…, { weekday: false })`); "Task due
  first" is a sort, and the default under `?show=due` (`defaultSort`). Filters has a Tag, found by typing
  (`boardTags`: tags someone on the board has; the chip shows the tag's own spelling). Escape lets go of chosen rows. Rows can be chosen (`list-selection.tsx`: a box per row and one
  for the page, then "Choose all N that match": `matchingLeadsAction` reads the list's own address, at most
  `MATCHING_CAP` = 2,000) for Move to, Assign, Tag, Export (`/api/leads/export`, CSV, formula-safe) and Remove, each
  through the single-lead change (`lib/leads/bulk.ts`), sent 500 at a time, asking first above 100, with Undo (each
  part says which ids it `changed`; Undo puts back only those, so a teammate's change in between stays; Tag's Undo is
  `bulkUntag`). Below `xl`
  the bar offers "Choose all N on this page", then all that match. Tags are
  picked with `TagPicker` (`components/leads/tag-picker.tsx`, on a lead and in bulk): each tag shows its count and the
  automations it starts (`TagChoice.starts`, from `automationsByTag`, any-tag automations and other ways in too); tagging many with one
  that starts an automation that's On asks first, and the server asks too (`bulkTag` refuses without `sure`, naming
  them in `starts`). Search matches a whole number typed any way (`searchDigits`: "+1 (917) 555-0123"; only when the whole search is a
  number, at least 3 digits, so an email's digits never match phones). Sorts: "Recently moved" puts moves the team made
  first (`STAGE_KNOWN`), HighLevel's import dates after; "Longest since contact" puts Signed and Not interested after the
  open stages; "Name, A to Z" puts named leads first, then email-only, then number-only; from `xl` the last column shows
  the figure sorted by. Empty chips and stages say what's empty ("No tasks are due"), never "no one matches these
  filters". Find gives the focus back to what opened it (from the phone menu: the page).
  A lead's page (`components/leads/record/`, `loading.tsx` shows `RecordSkeleton` at once): `RecordLayout` = exactly
  the window's height (the page never scrolls, each column does), header (a back icon, then row 1: name; stage and
  assignee as menus (dots, initials, "Assign to me"), Call, Text, Email (icons only on phones), ⋯ (log a contact made
  outside Spiral OS, "No reply needed", "Mark as unread" (only once they've written, `theyWrote`), and Remove last, which goes back to the board with Undo);
  from `sm`, how they came in and the tags (two below 2xl, then "+N"): a row under it all when the buttons fit beside
  the name (52rem of header, a container query), else straight under the name, before the buttons; on phones those and
  the assignee are under About, `PhoneLeadDetails`; on phones and tablets the conversation fills the screen, so the
  reply box is at the bottom even with no messages), then from `xl` three
  columns, each scrolling on its own: About (`details-panel.tsx`, labels beside values by container width, the pencil
  over the row's edge so values keep their width (its disc drawn only on hover or focus, so it never hides letters);
  About is 20rem from xl, 22rem from 2xl; an error shows under its field in the field's own words (the browser's own bubble is off, `noValidate`; `optional()` in
  `schemas.ts` never says "Invalid input"); edited in place with `useInlineEdit`: Escape cancels, one editor at
  a time, a choice from a list saves as it's picked with Undo; opt-outs (anyone can stop; only Marcel/OpsLabs can
  allow again, and an unsubscribe or spam report only after
  "They asked": `liftProblem` code `they_asked`), custom fields with empty ones folded), the conversation (chat-style,
  a reading column of at most 52rem, opens at the newest, day dividers; every email has one "Show the full email";
  the composer at the bottom (at rest, nobody writing and no draft, the subject waits, and on phones so do Text/Email,
  the tools and Send: the header's Text and Email open it): a plain line when sending is off or in Test, the subject (a new email to someone who
  wrote starts as "Re:" of their newest email, `suggestedSubject`), the words (one line until it's in use, then room
  for a few, more for an email from `lg`, growing to about a quarter of the window; the signature under an email; a
  send clears the box at once and gives the words back if it fails), then one row with Text/Email, "To …" (not on phones, so the row fits), Templates (always; none yet says
  where to add them), Insert (their details as words, from `ComposerInfo.merge`; templates are filled in the same way
  when picked, never {{codes}}), schedule and Send (⌘/Ctrl+Enter), which stays pressable and says what's missing; "R"
  or the "Jump to the reply box" link focuses it), and
  `ActivityStack` (Tasks (quick due dates, an optional time on New York's clock, `due_time` from `0023_task_times.sql`:
  "Due today, 4:00 PM", and a time already past today is overdue; Escape closes; a task's words open the same form to
  change it (a finished task's words are plain text: only its box reopens it); a tick or a reopen has Undo and the focus
  stays in the list, on its neighbour; its ⋯ moves it to tomorrow or next week (`moveTask`: only the day, its time stays) or deletes it after
  asking; `editTask` changes only what's given, one `task_edited` history line, `0028_task_edits.sql`), Notes (rows,
  the words first, long ones clamped, delete asks), History one
  under another, no tabs; Meetings, Automations and Files only when there are some). 1024–1279: the conversation beside one
  column that switches About / Tasks and notes (underline tabs; "Tasks and notes" carries the open tasks' count, with a
  spoken warning mark in the alert colour when one is overdue, there and on the phone's tab). Below: tabs (Conversation first). One DOM; CSS and a little state
  choose what shows. "← Leads" goes back to the board as it was left (`board-memory.ts`, sessionStorage: a real Back
  when opened from the board, else the last board address). Opening a lead marks their messages read. Auto-refresh
  every 30 s unless someone is dragging, typing, or has a dialog open (`holdRefresh`). Stage colours:
  `stage-series.ts` (validated; violet never beside blue). Data: `0010_leads.sql` (people.origin/plan/assigned_to/
  edited_fields/removed_at, lead_events, lead_notes, lead_tasks; actor columns have no foreign key on purpose).
- Sending and conversations (Leads v2 R1): `lib/messaging/` — every email and text goes through `outbox.ts`:
  queue (final words, merge fields filled) → claim (one transaction: `for update skip locked`, the send gate
  `gate.ts`, mark "sending" (one message per claim, so a server stopped mid-batch never strands untried ones), COMMIT)
  → provider call outside any transaction → record. Never re-sent on its own:
  a timeout or a crash leaves "unknown"/"sending" for `reconcile` (Gmail `rfc822msgid:`, Twilio message list);
  only failures that prove nothing went (`SendFailure` kind "retry") are tried again. The gate's order: address,
  too late (`max_late_at`), opt-out (`spiral.suppressions`, keyed by lower-case email or E.164: the one source of
  truth), removed lead, quiet hours (texts, 9 AM to 8 PM their time: their number's zone from libphonenumber's prefix table,
  `lib/messaging/phone-zones.ts`, data built by `scripts/phone-zones.mjs`; an area code that spans two zones waits for
  both, an unknown number uses Spiral NY's; the reply box and Try it say the same; defer/skip/ignore), daily email cap, and last
  the channel's mode (outbox/allowlist/live: `SENDING_MODE_*` env is the ceiling, Settings can only lower it,
  never "live" outside production; `lib/env.ts` also takes off/test/on in any case, and a value it can't read is
  outbox, never a crash; `/api/health` reads the env, so a bad setting fails the deploy's health check). Only a person's own conversation message sets first contact / moves New →
  Contacted. Email = Gmail API as `MAIL_SENDER` (info@) through a service account with domain-wide delegation
  (`lib/sources/google-service-account.ts`, `gmail-workspace.ts`, `mime.ts`; scopes gmail.send + gmail.readonly
  only); `inbound.ts importMail` reads info@'s history every minute (past 20 pages it carries on from the last record
  read, never the newest; a message Gmail no longer has is skipped, one that keeps failing is skipped after 3 runs;
  our own sent copy settles its outbox row by Message-ID instead of showing twice, and a lead's email Gmail kept twice
  (sent to info@ and to an address that passes it on to info@, like support@) shows once (by Message-ID; a copy kept as
  automatic, from a list, becomes their reply when a plain copy arrives: unread, one `message.received`); a group of
  Spiral NY's own (`List-Id` on `OWN_DOMAINS`) never makes a lead's email automatic; keeps only leads' mail and
  Spiral OS threads;
  bounces → opt-out only when they name one of our messages (thread or Message-ID); out-of-office kept but never a
  reply; Gmail-sent mail kept as "from Gmail" (`sent_outside`, `0029_sent_outside.sql`; with auto-sent, list or
  unsubscribe marks it's kept as automated, `sentByMachine`, so a drip never answers the reply chip), but mail that only claims to be from info@ without Gmail's own
  verdict (`lib/sources/mail-auth.ts`) is skipped; a Gmail-sent email counts as contact (New → Contacted, "with a
  reply sent from Gmail") only when it plainly answers the lead, `answersThem`: after an email of theirs in that
  thread or naming it, to that address alone (To, Cc and Bcc), with no unsubscribe, list, bulk or auto-sent marks;
  everything info@ sends lands in Sent alike, HighLevel's, Zaps' and mail merges too, so anything less moves
  nothing). Who really sent an email is read from the first
  Authentication-Results header, and only when Gmail (mx.google.com) wrote it: DMARC pass, or DKIM/SPF aligned with the
  From domain. Public endpoints read bodies through `lib/request-body.ts` (counted as they arrive, dropped past the
  limit: forms, Twilio 64 KB, unsubscribe 4 KB, Zapier 256 KB). Names that look like links or markup never fill
  `{{first_name}}` (`lib/names.ts` `plainName`). Texts = Twilio
  Messaging Service (`lib/sources/twilio.ts`); webhooks `/api/webhooks/twilio/{sms,status}` check the signature
  against `APP_URL` + path (`webhooks.ts`), a new number takes `pg_advisory_xact_lock` before making a lead
  (origin "phone"; a teammate's own cell never becomes one, `teamCell`), duplicate SIDs are dropped, STOP/START
  (OptOutType or the keywords; never "YES") update the opt-outs, delivery reports only move forward (`furthestReport`: a
  final word reported while the text is still "sending" is kept, never undone by an earlier report arriving late). Team alerts: a
  text to the assignee's cell, else Settings → Calls' chosen person, else everyone's, at most one per lead per 10
  minutes (none for a removed lead; `oneOff` alerts, a set-up stuck or finished, always go). Bounces: `bounceKind`
  (a delay report changes nothing; a bad address opts out, any 5.1.x or 5.2.1 code among a report's codes too; any other refusal marks the email not delivered, no
  opt-out). A text from a number two records share goes to the one on the board (`personForPhone`). Unsubscribe: HKDF-signed token of the message id; `/u/<token>` page (GET
  changes nothing) and `/api/unsubscribe/<token>` (POST, RFC 8058 one-click). Automated/marketing email gets
  List-Unsubscribe + the postal address. `/api/cron/messages` (scheduler, every 20 s) = dispatch + reconcile +
  mail import. `/api/dev/messages` simulates an incoming text/email locally (404 outside `next dev`).
  Data: `0011_messaging.sql` (tags, person_tags, custom_fields + people.fields, suppressions, messages,
  message_attachments, conversation_state, message_templates, settings; profiles.cell_phone/text_alerts/
  email_signature). Leads side: `lib/leads/messaging.ts` (conversation, composer rules, send/resend/cancel
  (Send again keeps the email's Reply-To and its stored files),
  read, tags, opt-outs), `attention.ts` (last message, unread, chips), `custom-fields.ts` (value set by hand →
  `edited_fields` "fields.<key>"). Team alerts link to `/leads/<id>`.
  UI: `components/leads/conversation/` (panel, bubbles, composer with templates, merge fields, schedule, quiet-
  hours prompt, drafts kept per lead and channel in `draft-store.ts`; full email in a sandboxed iframe with
  remote images off). Settings (`app/(os)/settings/(pages)/`, a route group with `layout.tsx` = the title and
  `SettingsNav` beside the page (a scrolling row on phones, scrolled so the link before the chosen one shows whole)):
  one page per area, each loading only its own data
  (`settingsViewer()` in `components/settings/settings-page.tsx`): you, sending, templates, newsletters, calls,
  automations, forms, tags, fields, opt-outs, highlevel, cutover. `/settings` opens Sending for Marcel/OpsLabs and You for the
  team; old `/settings#automations`-style links go to their page (`OLD_HASHES`). Sending's Off/Test/On and Pause save
  at once on their own (`setSendingMode`, `setSendingPaused`; On asks first), the rest with Save (`saveSending`
  never touches the switches, so a page opened before someone paused can't un-pause). Every automated email carries the
  postal address (CAN-SPAM): email On, and an automation that emails going On, need it (`postalAddressProblem`,
  `postalAddressNeeded`), it can't be emptied while either is On, and the switch-over checklist shows it. Tags: one row each
  with its leads (a link to `/leads?tag=`) and the automations it starts and ends (its goal; `automationsByTag`, `.ends`); rename and delete (one open at a time; Escape keeps the tag) say
  first that a renamed tag no longer starts or ends them. Lead fields: each says how many leads have it, and HighLevel's code names ("Multi Line 5i5q") ask to be renamed.
  Automations: a panel per folder, two columns from 2xl. Opt-outs: one row per person (`listOptOuts` groups by lead, else
  by address; searches name, email and phone; pages of `OPT_OUTS_PAGE` = 25), channel chips that Marcel/OpsLabs can
  lift (never a STOP); calls have opt-outs too ("do not call", from HighLevel or by hand), and `mayCall` refuses
  them. The builder
  (`settings/automations/[key]`) and the form editor (`settings/forms/[slug]`) sit outside the group, full width.
  Imports and syncs must never start an automation: their events are emitted with `starts: false`.
- HighLevel import (Leads v2 R2): read-only. `lib/sources/highlevel.ts` sends only GET plus POST `/contacts/search`
  (anything else throws `HighLevelRefused`), paces 8 a second (each parallel request takes its own slot), waits out a
  429, stops at 20,000 requests left today (`HighLevelBudgetError` → the run pauses until the window resets), and
  downloads files only from HighLevel's own hosts and paths (each redirect checked again, at most 3; the token only to
  its API host; a call's recording via
  `recordingUrl`, GET `.../messages/{id}/locations/{loc}/recording`, never the carrier's api.twilio.com address). Env: `GHL_PRIVATE_TOKEN`,
  `GHL_LOCATION_ID`. `lib/highlevel/`: `rules.ts` (client-safe: key tags, reasons), `map.ts` (pure rules: secrets
  never kept, field targets, opt-out channels, plan, facts → reasons → placement, messages, appointments), `store.ts`
  (idempotent writes keyed by HighLevel ids), `run.ts` (runs in resumable slices, one at a time: a lease plus a unique
  index; phases reference → contacts → signals (forms, opps, events, texts, a year of email) → reasons → people (6
  contacts read side by side) → messages → records → files → finish; a save never overwrites a Stop; a slice whose
  lease was taken stops; one contact that can't be saved is counted (`failed`, shown in Settings) and the rest come
  across; "Bring them over" reuses the newest finished read only if no full read started since (it would have cleared
  the facts), and the change marker then starts from that read (`cursor.basis`); a time HighLevel sends without an
  offset is New York's), `server.ts`
  (in-process worker via `after()`, `highLevelTick` for `/api/cron/highlevel`, every minute from the scheduler: carries
  a run on and starts a change check every 10 minutes once `highlevel_changes_since` exists), `status.ts` (Settings),
  `archive.ts` (CSV, formula-safe cells). Who comes across: an email or phone and a form, appointment (or HighLevel's
  appointment-confirmation email), opportunity, key tag, a text or call to Spiral NY (not a STOP alone) or a message
  sent by hand; HighLevel's "last activity" alone never counts (vendors and spam email info@), and Spiral NY's own
  addresses never come across (`isOwnAddress`: the team, HighLevel users, info@/support@-style inboxes on its
  domains; an agent's name@spiralny.com does). Placement: agents →
  Signed; opted out of email and texts, lost, or nothing in 182 days → Not interested; met → Thinking it over; in
  touch or booked → Contacted; else New. People already in Leads keep their stage (an agent moves to Signed) and their
  hand-edited fields. Imported messages arrive read with the conversation marked done; HighLevel threadIds are never
  stored as `thread_key` (replies start a new Gmail thread); automated emails keep text only. Opt-outs: a channel newly
  blocked in HighLevel is added (reason `imported`), and only when it's newly blocked or the address changed (one the
  team lifted isn't put back by the next sync); one HighLevel lifts is removed only if it was `imported`. Tags:
  `tags_applied` keeps the HighLevel tags already put on the lead, so one the team took off stays off until HighLevel
  adds it again. A STOP texted to HighLevel's number after the team lifted an opt-out opts them out again
  (`stopsSeen`, change checks only). A contact whose notes answer "not found" (404, 410, or a 400 saying so) gets `gone_at` and the change checks stop reading it (seen again in
  HighLevel's list, the mark goes). A file HighLevel sent to many leads (one flyer) is copied once and attached to every
  message and form answer that carries it (`highlevel_file_targets`, `0027_highlevel_file_targets.sql`). Data:
  `0012_highlevel.sql` (highlevel_contacts = archive + facts + reasons, highlevel_runs, highlevel_file_queue,
  highlevel_submissions, appointments, files; lead_notes source/external_id/author_name; messages call_seconds,
  call_result, imported_at; lead_events `imported`). UI: Settings → "Bringing leads over" (`/settings/highlevel`; preview → "Bring them
  over" → keeping up; Stop, Carry on, "Read everything again" = a full import that adds only what's missing and
  refreshes texts/statuses; totals counted from the records, files from the queue), board filter `?from=highlevel`,
  record Appointments and Files panels, calls (recordings play in place; a message's files answer Range requests, `fileResponse`, which Safari needs to play audio) and folded automated runs (3+ in a row, in the
  conversation and the history; long automated emails clamp to 4 lines), form answers under history lines, empty
  custom fields behind "Show N empty fields". Files are queued for every message that carries them, new or copied
  before; a failed copy waits (10 minutes, then an hour; `retry_at`, `0022_retries.sql`) and gives up after 3, and
  "Read everything again" tries those again; a refused address fails at once, for good (attempts 99). A message the
  team sent by hand counts as contact only if it reached them (`reachedThem`: not failed; a call only if answered);
  a try that didn't still brings them over (`tried`) but leaves them New. A full read gathers its facts apart
  (`facts_next`, `0025_highlevel_staged_facts.sql`) and swaps them in only when its signals finish, so a stopped read
  never leaves the change checks without reasons; a contact HighLevel no longer has (a 4xx) is counted `failed` and
  skipped; a meeting moved or canceled in HighLevel emits `appointment.changed/canceled` (`starts: false`); an
  opportunity's time is its newest change; a DND lift keeps an opt-out another HighLevel contact with that address
  still has; imported conversations are marked done only up to the first unanswered reply Spiral OS read itself;
  a phone-only person takes the same advisory lock a text does.
  `lib/storage` = file bytes (`.data/files` locally; production returns null until Supabase Storage is added, and
  copies wait). Never stored: "Create your Password" or any field/answer named like a password, PIN or SSN.
- Automations (Leads v2 R3): `lib/automations/`. An automation is a zod-checked JSON definition (`definition.ts`:
  trigger event + match + optional condition, `also` (up to 3 other ways it starts, each an event + match, `startsOf`; the
  trigger's condition holds for all; never with a meeting), exits, `oncePerPerson`, `subjectKey`, steps: email, text, alert, wait
  (minutes/hours/days keep the New York clock across DST; `at` = a time of day), before_appointment (minutes, negative
  = after), if/else, tags, stage, task, end), compiled to a flat program; each run is pinned to its version. The 12 in
  `library.ts` (wording copied from what HighLevel sent, or Spiral NY's own ask; Marcel approves before any is On) are kept in step with the
  code by `syncLibrary` (new ones start Off; a changed definition publishes a new version). Events: `emit(tx, …)` in
  the same transaction as the change (`events.ts`; people, forms, Leads mutations, tags, opt-outs, texts and mail in,
  HighLevel replies); `starts: false` for imports and syncs; a run's own events carry `cause` + depth (an automation
  never starts itself, chains stop at 3). `engine.ts`: `processEvents` (one at a time under a lease, renewed per batch;
  an event that fails is tried on the next ticks, then set aside with its error, `0024_event_errors.sql`, never holding
  up the rest) stops runs whose exit happened, re-times or ends appointment runs (a meeting moved earlier sends its
  reminders again for the new time), and starts runs only from events at or after the automation was switched to
  Test/On (a run starts at its event's time and skips the start when an exit already happened after it; catch-up and
  fill-in events never end other runs; a "do not call" never ends an email or text run); `runDue` claims due runs (`for update skip locked` + a 2-minute `locked_until`), one transaction
  per step (only if the run's step and context are still what it claimed: a meeting moved meanwhile re-times it first), checks the exits again before every action, defers a stop-on-reply send 60 s if info@ wasn't read in the
  last 90 s, skips a send past its `maxLateMinutes` ("missed"), and retries a failing step every 5 minutes, 3 times
  (counted per step). The mode is checked again under a lock where it matters: a run starts only if its automation
  is still in that mode (`stillLive`, share-locking the row `setMode` locks), and a step runs only while the
  automation's mode still matches the run (Off or switched: the run ends).
  A goal (`goal`: a tag, and optional words for each way it ends, `goalWords`): the tag ends the run at once
  (`goalEvent`, any spelling via `tagKey`) and every step checks it first (`goalReached`); `syncLibrary` makes a
  library goal's tag, so it's there to pick, never typed; a run that reached it is
  "done" with the goal's words as `exit_reason`, one that went through every step is "done" with none. "Who's been
  through it" sorts runs into groups (`run-filters.ts`, the same rule in SQL in `queries.ts`: everyone, in progress,
  reached, every step without it, stopped early, failed), counted over everyone (`runTotals`), one group at a time
  from the server (`automationRunsAction`, 50 a page, `0032_run_lists.sql`), each a row on one surface, two lines tall
  (who and how it ended; when, and what it did last, `lastAction`; a task's log names whose it is; the steps behind a chevron); the page's header line uses the goal's words too (`runCounts`).
  Emails and texts go through the outbox (`queueMessage`) as Spiral NY from info@, branded, with the address and an
  unsubscribe link. Modes: Off, Test (logs "Would email …", changes nothing, sends nothing), On; switching ends runs
  of the other kind. `/api/cron/automations` every 30 s from the scheduler; `/api/dev/automations` (dev only) runs a
  tick or skips a lead's wait. UI: Settings → Automations (`automations-section.tsx`: Off/Test/On, On asks first;
  owner/OpsLabs only), `/settings/automations/<key>` (steps in words, "Read the email" in the branded layout with
  merge fields as labelled blanks from `preview.ts`, exits, runs with their step log), and the record's Automations
  panel (what each does next; "Stop for this lead" asks first; a run with a goal has "Mark “<tag>”", which asks first,
  adds the tag and says the run is ending until the next tick ends it: `PersonRun.goal`). Test runs leave no lead
  history. Data:
  `0013_automations.sql` (automations, automation_versions, automation_events, automation_runs with one active run
  per automation + person + subject, automation_run_log; lead_events `automation_started`/`automation_ended`).
  Files on emails: a definition names its PDFs (`files`: key + the name the lead sees) and an email step carries up to 3
  (`attachments`: keys); the PDFs themselves are uploaded apart from the definition (`spiral.automation_files` →
  `spiral.files` → `lib/storage`, `0031_automation_files.sql`), so the library's automations keep following the code and
  a replaced file goes with every email from then on (the old bytes stay: queued and sent emails point at them).
  `attachments.ts` (client-safe rules: PDFs only, known by their bytes; 2 MB a file, 2.5 MB an email, since Gmail takes
  the whole email in one request), `files.ts` (upload, `filesNeeded`, `emailAttachments`). Uploads:
  `POST /api/automations/<key>/files` (Marcel/OpsLabs, same-site only, body capped as it arrives); GET
  `/api/automations/<key>/files/<slot>` downloads it (sandboxed). Test/On (`setMode`) and a publish while live refuse
  while a file an email carries isn't uploaded or an email's files are too large; at send a missing file fails the
  step in words, and the outbox never sends an email without a file it carries (gone: failed `file_missing`; a storage
  hiccup: tried again). The outbox reads stored files through `dispatchDeps().readFile` (`lib/storage`). Builder:
  Details → "Files its emails carry" (`components/automations/files.tsx`: names, upload/replace, download, remove asks
  and takes it off its emails), the email step's "Files it carries" (Attach a file: its files, or upload a new PDF),
  the preview and Try it list them, a step reads "Email “…”, with a file", and the header says what isn't uploaded.
  Where replies go: an email step's `replyTo` (up to 3, only Spiral NY's own domains, `replyAddressProblem`, since a
  reply can carry a W-9; the builder's "Their replies go to", blank = info@; Try it says it) → `messages.reply_to`
  (`0033_reply_to.sql`) → a Reply-To header. Mail read from info@ keeps only Gmail's pointer to an attachment, never
  a copy, so a signed W-9 stays in Gmail.
- Forms, onboarding and calendar (Leads v2 R4). Forms: `lib/forms/` — `definition.ts` (client-safe zod definition:
  fields text/long_text/email/phone/select/checkbox/sms_consent/photo/password, `target` = what an answer fills on the
  record, wording, thanks, consent `links`, Welcome `accounts`; `formProblems` in words; `FORM_LIBRARY` = HighLevel's
  Contact, Welcome, Welcome Referral (Cloud login only, so no password) and Welcome Park License (nothing set up)),
  `answers.ts` (one check for browser and server; `storedAnswers` never keeps the password; consent kept apart),
  `security.ts` (HMAC Welcome links: person + form + 60 days + nonce, single use via the unique `link_nonce`; signed
  page time: < 3 s = too quick, unreadable = out of date, > 24 h = stale, each answered with "send it again" (never a
  silent thanks: autofill can be quick); honeypot `website` (labelled so no autofill fills it; only it thanks a
  bot silently); rate limit 5/10 min and 30/day per keyed hash of the
  client address (Railway's documented X-Real-IP, else the right-most X-Forwarded-For), written first and counted after, so tries at the same moment can't all pass; `overLimit`
  and the try itself are both before the body is read, so a bad stamp or a honeypot counts too; the body cap is 2 MB plus
  each photo field's limit; skipped under `next dev`), `photo.ts` (type from the bytes; only what draws the picture is kept, an allowlist of JPEG
  segments, PNG chunks and WebP chunks, so EXIF, XMP, C2PA, comments and thumbnails go; a JPEG keeps only its
  orientation), `store.ts` (`syncForms`: library forms created, and ones nobody
  edited follow the code; `submitEntry`: photo to storage, person found or made (`via: "contact_form"`, so the
  first-contact nudge doesn't start), `form_submissions` row, `form.submitted` event (a second one from the same
  person and form within a day starts nothing), Welcome → onboarding; a removed lead's Welcome link no longer works,
  and an email another record has stays off this one; every form but a Welcome form needs an email or a phone when
  both are optional, `checkAnswers(…, { needsContact })`, `NO_CONTACT`). A password field must be required. Library forms with texting consent link
  spiralny.com's own policy pages (`SPIRAL_POLICY_LINKS`). Public
  page `/f/<slug>` (always light: `.force-light` takes the light tokens back and `dark:` skips it, and the page sets
  `color-scheme: light !important` on html and body over next-themes' inline dark, so a dark device never darkens
  the fields or paints a dark box behind the frame; never read the path in the root layout: it blocks prerendering; `?embed=1` is the
  bare form, see-through on the page around it (`?bg=1` keeps the grey), which posts its height to that page); `POST /api/forms/[slug]` (multipart, checks in order:
  active, size, honeypot (a bot is thanked, nothing kept), time trap (asked to send again), rate, link, answers). `next.config.ts` lets only
  spiralny.com frame `/f/*`; `proxy.ts` skips `f/` and `api/forms/`. Settings → Forms and `/settings/forms/<slug>`
  (each part a panel like Settings'; wording, questions with move/change/remove, consent links, accounts, paused (a
  Welcome form says only the person whose link it is may send it, once, within 60 days), live preview, embed code, what was
  sent; owner/OpsLabs). Sent forms show in the lead's history with their answers. Automations' `{{onboarding_link}}`
  is that lead's own signed link (`welcomeToken`); `/api/dev/forms` (dev only) makes one. `{{form_page}}` is the
  spiralny.com page a sign-up was filled on (from the WPForms email; `sitePage` keeps only https pages of
  spiralny.com, since the address comes from a hidden form field).
  The sign-up chain, matched to HighLevel's "Workflow Welcome New Agent & PL&R Tag" (read 2026-12-03): WPForms sign-up
  (Stripe inside the form) → `form.submitted` → `signup_welcome` (Park Your License → "✅ Welcome to SPiRALNY" with the
  Parking License text, Referral → the same subject with the Referral text, every 90%/100% sign-up → "✅ Welcome to
  SPiRALNY – Unlock Your Exclusive Access" with HighLevel's current text; once per person, where HighLevel re-entered
  and sent it twice when both the WPForms and Stripe Zaps tagged) → the Welcome form link → onboarding. "Successful
  licensing asociation" (a tag the team adds) → `licensing_association_welcome` (the card to Signed first, then the email). The six agent tags (`AGENT_TAGS`, confirmed by Spiral NY 2026-12-11) are spelled as HighLevel has them ("no licence", "asociation"); a tag matches however it's spelled (`lib/tag-key.ts` `tagKey`) in the import, tag triggers and the tag picker. Unfinished sign-up →
  `unfinished_signup` ("✅ You're Almost There!", linking back to `{{form_page}}`). Stripe itself is never connected.
  The agreement and W-9 (Spiral NY's ask, 2026-12-15; plan approved 2026-12-16): `agent_documents` (Sign-ups, Off):
  15 minutes after a completed sign-up or a welcome tag (`WELCOME_TAGS`: the five HighLevel's welcome workflow starts on,
  not "spiralny agent"; Spiral NY: "agents who got tagged with the Welcome email"), once per person, their plan's PDF from
  info@ (Park Your License, Referral, else the Independent Contractor Agreement, W-9 and onboarding form for 100%/90% and
  unknown plans; a run started by a plan's own welcome tag ("park license", "referral agent", "welcome new agent", "… no
  licence") sends that tag's packet whatever plan is on file; any other start goes by the plan on file; never an old
  tag), reminders with it again at 3 and 7 days
  (10 AM), then a task for the lead's assignee at 10 days; its goal is the tag "Documents received" (one click on the
  lead's page, the run's "Mark “Documents received”"; adding it ends
  the run at once: "Sent the documents back"; ten days without it: "Nothing back after 10 days"; a reply doesn't stop
  it) and it stops if they opt out. Their replies, the signed copies, go to info@ and support@ both (`DOCUMENTS_BACK_TO`,
  Spiral NY 2026-12-16, to keep a record of every contract; the first email says so). The three PDFs are the client's (kept only in
  gitignored `deliverables/contracts/`, uploaded per database in Details, Files; never in the repo). Every email gives
  `DOCUMENTS_PHONE`, (917) 397-6356, Agent Support's (Spiral NY, 2026-12-16), for questions; the PDFs stay as they are,
  with their own footer number (212-381-0596).
  Onboarding: `lib/onboarding/` — `crypt.ts` (SHA-512 crypt, Drepper's spec and vectors; the password becomes a `$6$`
  hash at once and only that is kept, AES-GCM encrypted, until Google has it; dropped on decline or after 30 days),
  `store.ts` (made from a Welcome form with a proposed `firstlast@spiralny.com`, team text; approve (anyone on the
  team; each Google account is a paid seat), decline, try again), `run.ts` (per step, recorded so nothing is made twice:
  Google account via `lib/sources/google-directory.ts` (a service account with its own admin role, no `sub`; marked
  "creating" with the address first, so a lost reply at that same address is recognised; an address someone or a group
  already has stops for the team), group(s), Cloud
  login via `lib/sources/wordpress.ts` (Application Password; "exists" is an error code with HTTP 500; random password,
  they set theirs at wp-login.php?action=lostpassword), then "Your SPiRALNY accounts are ready" (never a password; only
  when something was set up, so not for Park Your License), "Your SPiRALNY signature" (filled in with their name, cell
  and SPiRALNY email; to that address when they have one) and "New website profile" to `ONBOARDING_NOTIFY` (their photo attached, "<Name> photo.jpg", and a link to their record), and
  `kind = 'agent'`; 3 tries then "Needs a look" + team text; one set-up claimed at a time for 15 minutes, and only
  the claim's holder may record a step or the outcome; a role WordPress refuses waits for the team, saying so;
  a stuck set-up's password hash also goes after 30 days; declining says which accounts already made stay; their own
  email opted out: nothing is sent to it, the emails step says so and the team gets a text; WordPress calls refuse
  redirects (`requestJson` `redirects: "refuse"`: a redirected POST becomes a GET) and a login counts as made only
  with an id),
  `server.ts` (env connections, `/api/cron/onboarding` every minute, `kickOnboarding` after approval). `/onboarding`
  (the tool is live): needs a look, waiting for your yes (editable address, what will be made), being set up (refreshes
  itself), the last 10 finished (however old). Calendar: `lib/calendar/sync.ts` reads `CALENDAR_OWNER`'s primary calendar as them
  (after Google's 410, a meeting still to come that the full read no longer lists is canceled: `cancelMissing`)
  (`calendar.events.readonly`, domain-wide delegation) with a sync token (`/api/cron/calendar` every minute; a 410
  reads everything again and reports only real changes; the first read ever starts nothing, and its events are
  `fillIn`, so they end nothing either; a meeting keeps Google's own created time); meetings with known
  people (by email; Spiral NY's own addresses, strangers and all-day entries ignored; only meetings the owner organises
  or with a place or a video link, `ourMeeting`, since anyone can put an invitation on a calendar) become `appointments`
  (source google, `<eventId>|<email>`) and `appointment.booked/changed/canceled` events. The record shows Google's copy
  when HighLevel imported the same meeting. Files: `lib/storage` uses a private Supabase Storage bucket in production
  (`SUPABASE_SECRET_KEY` on the apikey header only; Storage's real error code is in the body). Data: `0014_public_forms.sql`
  (forms, form_submissions, form_hits; the WPForms table `form_entries` is Analytics'), `0015_onboarding.sql`.
- Calls (Leads v2 R5): `lib/calls/` — a call is a message (channel "call") like HighLevel's; recordings and voicemails
  are its attachments. In (`/api/webhooks/twilio/voice`, the number's "A call comes in" webhook): `startInboundCall`
  (a new number becomes a lead through `personForPhone`, the same lock texts use; withheld numbers never do; a call is
  `message.received`), the recording notice, then `<Dial>` rings the assignee's cell, else Settings' chosen person,
  else every owner/team cell at once (`ringTargets`), recorded `record-from-answer-dual`, each phone screened
  (`/screen`: press 1, because a phone's own voicemail answering counts as an answer); the Dial action (`/after`) ends
  it (connected only when `DialBridged` isn't "false") or plays the voicemail greeting and `<Record>` (`/voicemail`
  texts the team: missed call, voicemail length). Withheld callers ("anonymous", or keypad spellings like 266696687),
  toll-free numbers and the team's own cells are never leads (a teammate calling in rings the others); the team sees
  Spiral NY's number for a withheld caller (error 13214 otherwise). A voicemail no lead belongs to still texts
  everyone and plays in Settings → Calls, "Calls without a lead" (`callsWithoutALead`).
  Out (click to call, `app/(os)/leads/call-actions.ts`): `mayCall` (calls follow the texting switch: never a real lead
  from a test copy; your cell is needed) → a "call" message → Twilio rings your cell (`placeCall`, never retried) →
  `/bridge` asks you to press 1 (so your own voicemail never calls the lead) → `/bridge-go` `<Dial>`s the lead from
  `TWILIO_VOICE_NUMBER` with `/whisper` (the lead hears the outbound notice) → a connected call is
  `countAsContact`. `<Dial timeout>` is the ring minus Twilio's own 5 seconds. Needs a paid Twilio account (a trial
  blocks `<Record>`, `<Dial><Number>` and recording). `/status` follows your leg; `call_state`
  (ringing, calling_you, calling_them, voicemail, ended) shows "Calling your phone…" in the conversation.
  `/recording` queues each RE… once in `call_recordings`; `recordings.ts` claims each (10 minutes ahead, so the
  webhook's try and the tick never keep one twice), downloads the MP3, keeps it (storage +
  `message_attachments`), then deletes Twilio's copy. `/api/cron/calls` (every minute) keeps what failed and settles
  calls Twilio never finished (a hang-up during the greeting is a missed call). Every voice webhook checks Twilio's
  signature against APP_URL + path + query (`lib/calls/hooks.ts`). TwiML is built escaped in `twiml.ts`. Settings →
  Calls: who rings, for how long, and the three things people hear (Marcel approves them). Data: `0016_calls.sql`.
- The automation builder (Leads v2 R6): same definitions as R3, edited visually. Settings → Automations groups them by
  folder (`automations.folder`; the library's are in `library.ts` FOLDERS) with each one's status ("Never published",
  "Changes not published") and "New automation" (name, what starts it, folder → a custom automation, Off, with a starter
  email, as a draft). `/settings/automations/<key>` (`components/automations/workspace.tsx`): header (version, Off/Test/On
  once published), a sticky change bar (not saved / draft saved; the first problem in words links to its step; Save
  draft, Publish (owner/OpsLabs; anyone on the team drafts), Undo, Discard; leaving unsaved asks: a reload or closed tab through the browser, a link inside Spiral OS, Back,
  Find and Sign out with "Leave without saving?" (Save draft and leave, Leave without saving, Stay)), and tabs: Builder
  (`flow.tsx`: the start card, step cards, a "+" between steps (a quiet muted icon at rest, ink on hover or focus) with the step
  menu from `config.ts`, if/otherwise as two paths side by side from a 36rem flow (a row of checks only from 56rem, three or
  more always stacked; `@container/flow`), each as tall as its own steps, one selection style, problems on their card; a
  check that can't be shown as rows (the library's any/all/not) is shown in words and "Start this check over" asks first; a step in words (`describeStep` keeps fields as {{…}}) is drawn by `StepWords`
  (`step-words.tsx`) with its fields as chips, on the cards, the panel, the outline, Try it and a lead's Automations
  panel; `step-panel.tsx` beside: each step's fields in plain words, the words in
  `components/ui/token-editor.tsx` (fields and links as chips: "First name or “there”", a link alone on its line as a
  button; click one to change its fallback or its words and address; "Insert a field", "Add a link", "Edit as text";
  the value is the same text as before (`lib/tokens.ts` splits it), Enter is a line break, paste and copy are plain
  text with fields in their {{…}} form; also the email subject, texts, team alerts and Settings → Templates), a live
  email preview (`email-preview.tsx`), move/remove (asks); from `lg`, an outline in words below it),
  Details (two panels like Settings': name, what it's for, folder, archive; then `TriggerEditor`: start + narrowing (tags as chips, `TagsInput`), "Add another way it starts", "only if" rows from `conditions.tsx`, once
  per person, exits, "It's done when they're tagged" (the goal); archive for custom ones), Try it on a lead (`try-it.tsx` → `dry-run.ts`: every step, when, the
  lead's own words, checks, quiet hours, a pretend meeting when they have none; sends and changes nothing; uses the
  steps on screen, saved or not), Who's been through it, Every step taken (`history.tsx`). Server: `builder.ts`
  (`createAutomation`, `saveDraft` (a draft may be half-written), `publishDraft` (checked in words by `validate.ts`,
  the same check the browser shows; an if-step whose check was taken away stays empty and can't be published; a new version, runs keep theirs; a library automation published here gets
  `customized_at` and `syncLibrary` never touches it again), `discardDraft`, `archiveAutomation` (custom only, Off,
  runs end)); `tree.ts` (pure step-tree edits); `queries.ts` lists never-published ones too. Data: `0017_automation_builder.sql`.
- The cutover (Leads v2 R7): `/settings/cutover` ("Switching over" in the Settings list; `lib/cutover/status.ts`,
  `components/settings/cutover-checklist.tsx`): the charcoal band (steps done, one equal segment per step filled from
  the left), then four stages in order (panels, two columns from `2xl`)
  (everything connected, side by side, turning Spiral OS on, before canceling; modes in words as Off / Test / On). Spiral OS ticks what it can see (each
  connection, the sending modes, automations in Test/On, the contact form used, HighLevel's change check: the last
  finished `changes` run, the same one "Bringing leads over" shows, and not done once it's over 30 minutes old); the outside
  steps (HighLevel's email workflows paused, Zaps repointed, numbers moved, toll-free and A2P, final import, archive, old
  mail domains, HighLevel's Google access, cancelling) are ticked by Marcel or OpsLabs, kept with who and when in
  `settings` key `cutover`, plus the date of HighLevel's last marketing email (cancel no earlier than 30 days after:
  CAN-SPAM). "The last 7 days, side by side": HighLevel's automated messages beside Spiral OS's Test would-sends, per
  lead. Zaps: `/api/webhooks/zapier/contact` (`lib/cutover/zapier.ts`; `ZAPIER_SECRET` ≥ 24 characters, header
  `x-spiral-secret` or Bearer; JSON or form; HighLevel's "add or update a contact" fields in any spelling: the person
  found or added with blanks filled, tags added once (starting their automations), notes kept once; a retry does nothing
  twice; state only NY/GA). Going live with a meeting automation: the switch offers "Start it for them" for meetings
  already booked (`catchUpMeetings`: `appointment.booked` events with `forAutomation`, so only that automation starts;
  its own checks apply; HighLevel's copy of a Google meeting and a meeting that already had a run of that kind are
  left out, so nothing is ever sent twice; the switch says how many, `meetingsForCatchUp`). Ticks are changed under a
  row lock (`updateCutover`), so two people ticking at once both keep theirs; each step reads in plain words, its
  technical how behind a "?" (`Item.tech`). A Zap never refills a state the team set or cleared by hand.
  Data: `0019_cutover.sql` (lead_notes source `zapier`).
- Newsletters: one email to many leads, through the same outbox as everything else (Gmail as info@; no mail service
  bought). `lib/newsletters/`: `rules.ts` (client-safe: limits, the audience and draft schemas, `wordsProblems` in words:
  no "my_" fields, since it comes from Spiral NY, and a name, phone or plan field needs a fallback, words or ""), `store.ts`
  (who gets it: people on the board (not removed, not lead_sheet-only) in the chosen stages, with any of the chosen tags,
  an email, not opted out, one per address (the oldest record); counted live while editing, snapshotted into
  `newsletter_recipients` when it starts; drafts save only over the version they opened (`base`); scheduling, Cancel,
  Stop (cancels what's queued, nobody else gets it), Duplicate, Delete (only one that never started); figures per
  newsletter: got it, still going, not delivered, not sent, replied (an inbound email whose In-Reply-To/References names
  it), unsubscribed (`suppressions.message_id`)), `engine.ts` (`processNewsletters`, `/api/cron/newsletters` every minute
  from the scheduler: under one advisory lock, at most `PER_MINUTE` = 10 a minute and never into the last `RESERVE` = 300
  of the daily email cap (kept for conversations and automations); each person re-checked (opted out, removed, email
  changed) just before their email is queued as marketing with List-Unsubscribe and the postal address, so it never
  counts as contact or answers the reply chip; it waits while sending is paused or email isn't On (`whyWaiting`, said on
  the page), is "Not sent" if it can't start within 24 hours of its time, and what's left after 72 hours is skipped "too
  late"; the audience is capped at what 72 hours can carry, `maxAudience`), `words.ts` (status lines), `compose.ts`.
  UI: Settings → Newsletters (`newsletters-section.tsx`: Going out, Drafts, Sent; subjects show fields as labelled blanks,
  `SubjectWords`), `/settings/newsletters/<id>` outside the group, full width (`newsletter-editor.tsx`: the words, who gets
  it with live counts and the pace, a live preview, "Send a test to me" (to your own email, purpose test), Schedule…
  (now or a New York day and time; Marcel/OpsLabs only, as are Cancel and Stop; anyone on the team drafts), the change
  bar, and after it starts: how it went and who it went to). A lead's conversation shows it as "Newsletter".
  Data: `0030_newsletters.sql` (newsletters, newsletter_recipients, messages.newsletter_id, suppressions.message_id).
- Speed: every page answers in well under half a second on the embedded database in dev; typing in the builder, form
  editor and composer paints within two frames. Keep it so: indexes for anything a list or tick filters on
  (`0018_speed.sql`), memoized cards where one change would redraw many (`flow.tsx` StepCard with stable handlers),
  previews that catch up after typing pauses (the builder's email preview), and no remount keyed on text being typed.
- Forms that save through a Server Action submit with `onSubmit` + `preventDefault`, never `<form action>`: React
  empties a form after its action even when the save failed (sign-in hands the email back in its state instead).
  The shell's first Tab stop is "Skip to the page" (`#page`); buttons share the app's 2px orange focus outline; toasts
  rise above the reply box on a lead's page (`data-lead-page` in `globals.css`). Not-found pages use `NotHere` (one
  card width; automations and forms in Settings have their own); `/f/<slug>` has its own light, branded one.
  Regressions found in reviews live in `test/regressions/` (HighLevel ones share `highlevel/hl-fake.ts`).
- `app/sign-in/` — Supabase email + password sign-in (team logins land on Leads, Marcel and OpsLabs on
  Analytics). `proxy.ts` refreshes the session (`getClaims`) and lets Server Action POSTs through when signed
  out (the action's own `requireUser()` redirects; a proxy redirect would hand the page HTML). `?next=` is followed
  only to a path on this site (`lib/auth/next-path.ts` `safeNext`).
- `lib/auth/session.ts` — `getSession` / `requireUser` / `canSee` / `isManager` (roles: owner, team, opslabs;
  managers = owner and OpsLabs).
- `lib/db/` — Postgres (`DATABASE_URL`) or embedded PGlite locally; `runMigrations`.
- `supabase/migrations/` — numbered, re-runnable SQL. All tables in schema `spiral`, RLS on, no grants to
  anon/authenticated. Apply to Supabase with `npm run db:migrate`.
- `lib/analytics/` — `build.ts` (the period view; real vs sample per source), `deep.ts` (period: almost-page-one,
  movers, competing pages without sitelinks, click rate by position, questions, website sources by site),
  `long.ts` (range-independent: 16-month search, sign-ups by month/plan, inquiry-month outcomes, backlog,
  onboarding, sheet health, reply rate by week/month), `items.ts` (detail panels), `insights.ts` (findings:
  named thresholds, fix/watch/opportunity/good, `topFindings` for the Overview), `queries.ts` (core SQL),
  `details.ts` (plans, lead status, search/page groups, website, cold email funnel and steps, coverage),
  `groups.ts` (plain rules for search and page groups, shown on the page), `sample.ts`, `range.ts`.
- `components/analytics/` — `dashboard.tsx` (the five page layouts), findings, detail panel, trend cards
  (StackCard / MonthlyBarsCard / ReplyRateCard, all with a table view), deep sections, charts, tables, OpsLabs-only
  connections panel (stays on the Overview). New sections show "Shows once X is connected", never sample numbers.
  `lib/tools.ts` — the 10 tools.
- `lib/sources/` — one API client per source (plain `fetch`, injected for tests): Google OAuth (PKCE),
  GA4 Data API, Search Console, Gmail, Instantly v2, and the WPForms notification parser (a sign-up email touches
  Leads only when Gmail confirms it came from `FORM_EMAIL_SENDERS`, default spiralny.com; any other counts in
  Analytics only, `form_entries.sender_verified`). Every endpoint
  and field name comes from the official spec (Google discovery docs, Instantly OpenAPI); cite it in the file.
- `lib/sync/` — `runSync` holds a database lease (`lease.ts`, `spiral.sync_state`, heartbeat per step; also
  progress markers) and runs forms → lead sheet → instantly → gsc → ga4, logging each in `spiral.sync_runs`.
  `dueSources()` catches up per source (a run cut short by a deploy re-runs only what's missing). A step
  returns "skipped" (sample data stays) when connected but empty. `server.ts` = env config, one-at-a-time
  lock, `after()`, `syncDue()`. Triggered by `/api/cron/sync` (Bearer `CRON_SECRET`), "Sync now", and Google
  connect. `scheduler.ts` (started by `instrumentation.ts` in production) asks `/api/cron/sync?when=due`
  every 10 minutes (once a day after 6 am New York), asks `?only=forms` every minute (`checkForms`: new form
  emails only, shares the lease, logs a run only when it stored something, so empty checks never clear the
  Analytics cache), asks `/api/cron/automations` every 30 seconds (and onboarding, calendar,
  calls and newsletters every minute), and warms the cache on start; `self.ts` calls the server's own `/api/cron/*` routes,
  because cached work must run inside a request.
- Speed: `lib/analytics/index.ts` caches views with `"use cache"`, keyed by range + New York day + data
  version (newest *finished* `sync_runs` time; running steps never clear the cache): `cachedView` per range,
  `cachedLong` once a day, `cachedItem` per panel. Each page caches its rendered output with the same key, and
  `/api/cron/warm` builds 28 days first, then the other ranges and the long view, after each sync (it reports
  heap/RSS; `cacheMaxMemorySize` is 256 MB in next.config.ts). Keep queries parallel (`Promise.all`) and Recharts
  behind `components/analytics/lazy-plots.tsx`. Production: one Railway replica in `iad` (Virginia) beside
  Supabase `us-east-1` (settings live on Railway; `railway.json` is no longer read); `DATABASE_URL` is the session pooler, TLS verified with `lib/db/supabase-ca.ts`.
- `lib/people.ts` — one record per person: `findPerson` matches by email, else a phone on a person with no
  email yet (a phone-only upsert takes the same advisory lock a text from that number does, so two deliveries at once
  make one person); `upsertPerson` never blanks out data, never overwrites `edited_fields` (changed by hand in Leads),
  and a completed sign-up always moves the card to Signed. The lead sheet no longer feeds Leads (user's call,
  2026-12-01): its sync links rows for Analytics only (`setStage: false`); people known only from the sheet
  (`origin = 'lead_sheet'`) stay off the board until they fill a form or are added by hand. A source set by hand
  bumps `people_version`, which is part of the Analytics data version. Plans: `lib/plans.ts` (`normalizePlan`
  and the same rule in SQL, `planCaseSql`, tested against each other; package names count too: "Platinum No
  Commission Splits" is 100%, "Premium" is 90%; the newest backfill, `0021_plan_names.sql`, carries the SQL copy).

## Commands
- `npm run dev` — local app (no env needed; embedded database + dev-only session)
- `npm test` — vitest (migrations, analytics and the full sync run on in-memory PGlite with API fixtures)
- `TEST_DATABASE_URL=postgres://…/spiral_test npm test` — also the real-Postgres concurrency tests (sending
  from several servers at once, simultaneous texts); the database name must contain `spiral_test` (it's rebuilt; a
  file that rebuilds it too takes a sibling database of its own, `test/own-database.ts`, so they can run side by side).
  A throwaway server: `initdb -D <dir> -U postgres --auth=trust`, then
  `pg_ctl -D <dir> -o "-p 5499 -c unix_socket_directories='' -c listen_addresses=localhost" start`.
- `npm run typecheck`, `npm run build`
- `npm run ui:check` (Analytics) and `npm run ui:leads` (Leads, a lead's page, Settings: every width and theme; the
  team's day end to end, Settings, a conversation and a reply on the board, which write "UI check …" data, so only against
  localhost; part 7 checks what HighLevel brought over, read-only; part 8 walks an automation in Test mode and puts
  it back; part 9 sends the contact form and a Welcome form and approves and declines on Onboarding; part 10 Calls
  settings; part 11 builds, publishes, tries and archives an automation; part 12 the switch-over checklist; part 13
  newsletters; part 14 files on an automation's emails) — real headless Chrome, no packages
- `DATABASE_URL=… npm run db:migrate` — apply migrations to Supabase
- `DATABASE_URL=… npm run grant -- <email> <owner|team|opslabs> ["Name"]` — give a Supabase Auth user access
