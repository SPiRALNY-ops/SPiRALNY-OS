/**
 * Messages coming in: texts from Twilio's webhook and email read from info@'s mailbox.
 *
 * Texts: a number Spiral OS doesn't know becomes a new lead (origin "phone"). Two texts from a new
 * number arriving at the same moment must not make two leads, so each one takes a lock on the
 * number (pg_advisory_xact_lock) before looking the person up. Twilio may send a webhook twice:
 * the message's SID is unique, so the second is dropped. STOP and START (Twilio's Advanced Opt-Out
 * tells us which in OptOutType; without it, the same keywords) update the opt-out list.
 *
 * Email: info@ gets all sorts of mail, so only messages from people on the board, or in a thread
 * Spiral OS started, are kept. Bounces become opt-outs; out-of-office replies are kept but marked,
 * so they never count as a reply. Emails the team sends from Gmail itself are kept too, so the
 * conversation is whole; one counts as contact only when it plainly answers the lead (`answersThem`).
 */
import { emit } from "@/lib/automations/events";
import type { Db } from "@/lib/db/types";
import { OWN_DOMAINS } from "@/lib/highlevel/rules";
import { isAutomatedSender, toE164, toStoredPhone } from "@/lib/phone";
import { HistoryExpired, type GmailFullMessage, type Mailbox } from "@/lib/sources/gmail-workspace";
import { verifiedSender } from "@/lib/sources/mail-auth";
import { HttpError } from "@/lib/sources/http";
import { addressList, firstAddress, headerMap, parseAddress, readPayload } from "@/lib/sources/mime";
import { acquireLease, readMarker, releaseLease, renewLease, writeMarker } from "@/lib/sync/lease";
import { countAsContact, queueMessage, suppress } from "./outbox";
import { readSettings } from "./settings";
import { htmlToText, newPart, snippetOf } from "./render";

type Tx = Pick<Db, "query">;

/** Twilio's default opt-out and opt-in keywords (Advanced Opt-Out docs), matched as the whole message. */
const STOP_WORDS = new Set(["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "REVOKE", "OPTOUT"]);
const START_WORDS = new Set(["START", "UNSTOP"]);

export function optOutIntent(optOutType: string | null, body: string): "stop" | "start" | null {
  const t = optOutType?.toUpperCase();
  if (t === "STOP") return "stop";
  if (t === "START") return "start";
  if (t) return null; // HELP: Twilio answers it itself
  const word = body.trim().replace(/[.!]+$/, "").toUpperCase();
  if (STOP_WORDS.has(word)) return "stop";
  if (START_WORDS.has(word)) return "start";
  return null;
}

export async function unsuppress(tx: Tx, s: { channel: "email" | "sms" | "call"; address: string; actorId?: string | null; personId?: string | null; via: string }) {
  const rows = await tx.query("delete from spiral.suppressions where channel = $1 and address = $2 returning address", [s.channel, s.address]);
  if (rows.length && s.personId) {
    await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, $2, 'opted_in', $3::jsonb)", [
      s.personId,
      s.actorId ?? null,
      JSON.stringify({ channel: s.channel, via: s.via }),
    ]);
  }
  return rows.length > 0;
}

/**
 * The lead a phone number belongs to, made when it's new (origin "phone"). Takes a lock on the
 * number first, so two texts or calls from a new number at the same moment make one lead.
 */
export async function personForPhone(tx: Tx, from: string): Promise<{ id: string; full_name: string | null; origin: string; removed_at: Date | null }> {
  await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`phone:${from}`]);
  const stored = toStoredPhone(from);
  let [person] = await tx.query<{ id: string; full_name: string | null; origin: string; removed_at: Date | null }>(
    // Someone on the board first (a removed lead with the same number never takes their messages).
    "select id, full_name, origin, removed_at from spiral.people where phone = $1 order by (removed_at is not null), (origin = 'lead_sheet'), first_seen_at limit 1",
    [stored],
  );
  if (!person) {
    [person] = await tx.query(
      `insert into spiral.people (phone, origin, source, stage, stage_changed_at, first_seen_at)
       values ($1, 'phone', 'unknown', 'new', now(), now()) returning id, full_name, origin, removed_at`,
      [stored],
    );
    await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, 'created', $2::jsonb)", [
      person.id,
      JSON.stringify({ via: "phone" }),
    ]);
    await emit(tx, { type: "lead.created", personId: person.id, data: { via: "phone" } });
  } else if (person.origin === "lead_sheet") {
    // Known only from the old lead sheet: texting Spiral NY puts them on the board.
    await tx.query("update spiral.people set origin = 'phone', stage = 'new', stage_changed_at = now(), updated_at = now() where id = $1", [person.id]);
    await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, 'created', $2::jsonb)", [
      person.id,
      JSON.stringify({ via: "phone" }),
    ]);
    await emit(tx, { type: "lead.created", personId: person.id, data: { via: "phone" } });
  }

  return person;
}

/**
 * Texts the team about a new message: the lead's assignee, or everyone with alerts on when nobody
 * is assigned. At most one alert per lead per person every 10 minutes, so a burst of texts is one
 * buzz, not five.
 */
/**
 * A text to the lead's assignee, at most one per lead per cell in 10 minutes. When the assignee
 * can't get one (no cell, alerts off, no longer on the team), the same way a call rings: Settings'
 * chosen person, else everyone with alerts on. `personId` null is a voicemail no lead belongs to (a
 * hidden number): everyone hears, each time (there's no lead to look at, so every voicemail is news).
 */
/**
 * `oneOff`: an event that happens once (a set-up finished or stuck), so it always goes; the
 * 10-minute limit is for messages, which can come in bursts.
 */
export async function alertTeam(tx: Tx, a: { personId: string | null; text: string; oneOff?: boolean }) {
  const [p] = a.personId ? await tx.query<{ assigned_to: string | null }>("select assigned_to from spiral.people where id = $1", [a.personId]) : [];
  const reachable = (userId: string | null) =>
    tx.query<{ cell_phone: string }>(
      `select cell_phone from spiral.profiles
        where cell_phone is not null and text_alerts and role in ('owner', 'team') and ($1::uuid is null or user_id = $1::uuid)`,
      [userId],
    );
  let recipients = p?.assigned_to ? await reachable(p.assigned_to) : [];
  if (!recipients.length && p?.assigned_to) {
    const chosen = (await readSettings(tx)).calls.ringUserId;
    if (chosen && chosen !== p.assigned_to) recipients = await reachable(chosen);
  }
  if (!recipients.length) recipients = await reachable(null);
  for (const r of recipients) {
    const [recent] = a.personId && !a.oneOff
      ? await tx.query("select 1 from spiral.messages where purpose = 'alert' and to_address = $1 and person_id = $2 and created_at > now() - interval '10 minutes' limit 1", [
          r.cell_phone,
          a.personId,
        ])
      : [];
    if (recent) continue;
    await queueMessage(tx, {
      personId: a.personId,
      channel: "sms",
      purpose: "alert",
      to: r.cell_phone,
      bodyText: a.text,
      senderId: null,
      quietHours: "ignore",
    });
  }
}

const alertName = (name: string | null, phone: string) => name ?? phone;

/** A number that is one of the team's own cells (a teammate replying to an alert, or calling in). */
export async function teamCell(tx: Tx, e164: string | null): Promise<boolean> {
  if (!e164) return false;
  const [r] = await tx.query("select 1 from spiral.profiles where cell_phone = $1 limit 1", [e164]);
  return Boolean(r);
}
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

export type InboundSms = {
  sid: string;
  from: string;
  to: string;
  body: string;
  media: { url: string; contentType: string }[];
  optOutType: string | null;
};

export type ReceiveResult = { status: "stored" | "duplicate" | "ignored"; personId?: string; messageId?: string };

export async function receiveSms(db: Db, m: InboundSms, opts: { appUrl: string | null }): Promise<ReceiveResult> {
  const from = toE164(m.from);
  // Short codes and toll-free numbers are machines (banks, carriers): they never become leads.
  if (!from || isAutomatedSender(m.from)) return { status: "ignored" };
  return db.transaction(async (tx) => {
    const [dup] = await tx.query("select 1 from spiral.messages where provider = 'twilio' and provider_id = $1", [m.sid]);
    if (dup) return { status: "duplicate" };
    // A teammate's own cell (replying to an alert text) is never a lead; their STOP or START still holds.
    if (await teamCell(tx, from)) {
      const intent = optOutIntent(m.optOutType, m.body);
      if (intent === "stop") await suppress(tx, { channel: "sms", address: from, reason: "stop", detail: m.body.slice(0, 40) });
      if (intent === "start") await unsuppress(tx, { channel: "sms", address: from, personId: null, via: "text" });
      return { status: "ignored" };
    }
    const person = await personForPhone(tx, from);

    const [row] = await tx.query<{ id: string }>(
      `insert into spiral.messages (person_id, channel, direction, status, from_address, to_address, body_text, snippet, provider, provider_id, sent_at)
       values ($1, 'sms', 'in', 'received', $2, $3, $4, $5, 'twilio', $6, now())
       on conflict (provider, provider_id) where provider_id is not null do nothing
       returning id`,
      [person.id, from, toE164(m.to) ?? m.to, m.body, snippetOf(m.body) || (m.media.length ? "Sent a picture" : ""), m.sid],
    );
    if (!row) return { status: "duplicate" };
    for (const [i, media] of m.media.entries()) {
      await tx.query(
        "insert into spiral.message_attachments (message_id, filename, content_type, size_bytes, provider_ref) values ($1, $2, $3, 0, $4)",
        [row.id, `picture-${i + 1}`, media.contentType || "application/octet-stream", media.url],
      );
    }

    const intent = optOutIntent(m.optOutType, m.body);
    // A text from them (not STOP or START) is a reply: automations that stop on a reply stop.
    if (!intent && !m.optOutType) await emit(tx, { type: "message.received", personId: person.id, data: { channel: "sms", messageId: row.id } });
    if (intent === "stop") await suppress(tx, { channel: "sms", address: from, reason: "stop", detail: m.body.slice(0, 40), personId: person.id });
    if (intent === "start") await unsuppress(tx, { channel: "sms", address: from, personId: person.id, via: "text" });
    if (!intent && !m.optOutType && !person.removed_at) {
      const link = opts.appUrl ? ` ${opts.appUrl.replace(/\/+$/, "")}/leads/${person.id}` : "";
      await alertTeam(tx, { personId: person.id, text: `Spiral OS: ${alertName(person.full_name, from)} texted: "${clip(m.body || "a picture", 80)}"${link}` });
    }
    return { status: "stored", personId: person.id, messageId: row.id };
  });
}

// ---- Email from info@ ----------------------------------------------------------------------------

const BOUNCE_FROM = /^(mailer-daemon|postmaster)@/i;

/** Out-of-office and other automatic replies, by the headers RFC 3834 and mail servers use. */
export function isAutoReply(h: Map<string, string>): boolean {
  const auto = h.get("auto-submitted")?.trim().toLowerCase();
  if (auto && auto !== "no") return true;
  if (h.has("x-autoreply") || h.has("x-autorespond")) return true;
  const precedence = h.get("precedence")?.trim().toLowerCase();
  // "list" from one of Spiral NY's own groups (support@ passing a lead's email on to info@) is still
  // the lead writing, not a machine.
  if (precedence === "list" && ownList(h.get("list-id"))) return false;
  if (precedence && ["bulk", "junk", "auto_reply", "list"].includes(precedence)) return true;
  return /^(automatic reply|auto(matic)?[- ]?reply|out of (the )?office|autoreply)\b/i.test(h.get("subject")?.trim() ?? "");
}

/** A List-Id naming a group on one of Spiral NY's own domains ("<support.spiralny.com>", as Google Groups writes it). */
function ownList(listId: string | undefined): boolean {
  const id = listId?.match(/<([^<>\s]+)>/)?.[1] ?? listId?.trim();
  if (!id) return false;
  const host = id.toLowerCase();
  return OWN_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

export type ImportResult = { status: "ok" | "busy" | "started"; checked: number; stored: number; bounced: number };

const LEASE = { key: "gmail_import_lease", minutes: 2 };
const MARKER = "gmail_history_id";
const FAILURES = "gmail_import_failures";
/**
 * The messages already looked at since the history marker (most aren't a lead's, so nothing is
 * stored for them): a run that runs out of time carries on after them next time, instead of reading
 * the same backlog again and never reaching what's behind it.
 */
const CHECKED = "gmail_import_checked";

/**
 * Reads what's new in info@ since last time (Gmail's history), keeps what belongs to a lead's
 * conversation, and moves the marker on. The first run only notes where the mailbox is today.
 */
export async function importMail(deps: { db: Db; mailbox: Mailbox; mailAddress: string; budgetMs?: number }): Promise<ImportResult> {
  const { db, mailbox } = deps;
  const lease = await acquireLease(db, LEASE);
  if (!lease) return { status: "busy", checked: 0, stored: 0, bounced: 0 };
  const result: ImportResult = { status: "ok", checked: 0, stored: 0, bounced: 0 };
  const started = Date.now();
  try {
    const from = await readMarker(db, MARKER);
    if (!from) {
      const profile = await mailbox.profile();
      await writeMarker(db, MARKER, profile.historyId);
      await writeMarker(db, "gmail_import_at", new Date().toISOString());
      return { ...result, status: "started" };
    }
    let ids: string[];
    let next: string;
    try {
      ({ ids, historyId: next } = await mailbox.messagesAddedSince(from));
    } catch (error) {
      if (!(error instanceof HistoryExpired)) throw error;
      // Gmail no longer has history that far back: look at the last few days by date instead.
      const since = new Date((await readMarker(db, "gmail_import_at")) ?? Date.now() - 86_400_000);
      const after = Math.floor((since.getTime() - 3_600_000) / 1000);
      // Gmail's list comes newest first: read it oldest first, as history is, so a reply typed in
      // Gmail finds the lead's email it answers (`answersThem`).
      ids = (await mailbox.search(`after:${after}`, 500)).map((m) => m.id).reverse();
      next = (await mailbox.profile()).historyId;
    }

    // Skip what's already stored (our own sends come back through history too).
    const known = new Set(
      (await db.query<{ provider_id: string }>("select provider_id from spiral.messages where provider = 'gmail' and provider_id = any($1::text[])", [ids])).map(
        (r) => r.provider_id,
      ),
    );
    // One message that can't be read must never hold up the rest: a message Gmail has since deleted
    // (an autosaved draft replaced by the next, a message deleted for good) is skipped at once; any
    // other failure is tried again on the next run, and after 3 runs it's skipped too.
    const failures: Record<string, number> = JSON.parse((await readMarker(db, FAILURES)) ?? "{}");
    const progress = JSON.parse((await readMarker(db, CHECKED)) ?? "null") as { from: string; ids: string[] } | null;
    const checked = new Set(progress?.from === from ? progress.ids : []);
    const saveProgress = () => writeMarker(db, CHECKED, JSON.stringify({ from, ids: [...checked] }));
    for (const id of ids) {
      if (known.has(id) || checked.has(id)) continue;
      if (Date.now() - started > (deps.budgetMs ?? 40_000)) {
        // Out of time: keep the marker where it was, and what's been looked at, so the next run
        // carries on from here.
        await saveProgress();
        return result;
      }
      result.checked++;
      let outcome: Awaited<ReturnType<typeof importOne>>;
      try {
        outcome = await importOne(deps, id);
      } catch (error) {
        if (error instanceof HttpError && (error.status === 404 || error.status === 410)) outcome = "skipped";
        else {
          failures[id] = (failures[id] ?? 0) + 1;
          await writeMarker(db, FAILURES, JSON.stringify(failures));
          if (failures[id] < 3) throw error;
          console.error(`Gmail import: skipping message ${id} after 3 failures:`, error);
          outcome = "skipped";
        }
      }
      if (outcome === "stored") result.stored++;
      if (outcome === "bounced") result.bounced++;
      checked.add(id);
      if (checked.size % 25 === 0) await saveProgress();
      // Ran past the lease and another server took over: it carries on from the marker; this one stops.
      if (!(await renewLease(db, lease))) {
        await saveProgress();
        return result;
      }
    }
    await writeMarker(db, FAILURES, "{}");
    await writeMarker(db, CHECKED, "null");
    await writeMarker(db, MARKER, next);
    await writeMarker(db, "gmail_import_at", new Date().toISOString());
    return result;
  } finally {
    await releaseLease(db, lease);
  }
}

type PersonRef = { id: string; full_name: string | null };

async function personByEmail(db: Tx, email: string): Promise<PersonRef | null> {
  const [p] = await db.query<PersonRef>(
    "select id, full_name from spiral.people where lower(email) = lower($1) and origin <> 'lead_sheet' limit 1",
    [email],
  );
  return p ?? null;
}

/** The person whose conversation this thread or reply belongs to, from Spiral OS's own messages. */
async function personByThread(db: Tx, threadId: string, refs: string[]): Promise<PersonRef | null> {
  const [p] = await db.query<PersonRef>(
    `select pe.id, pe.full_name from spiral.messages m join spiral.people pe on pe.id = m.person_id
      where m.channel = 'email' and (m.thread_key = $1 or m.rfc_message_id = any($2::text[]))
      order by m.created_at desc limit 1`,
    [threadId, refs],
  );
  return p ?? null;
}

const idsIn = (value: string | undefined) => value?.match(/<[^<>\s]+>/g) ?? [];

/**
 * Automated mail's marks on an email sent as info@ from outside Spiral OS (a HighLevel drip, a Zap,
 * a mail merge): an unsubscribe or list header, or the auto-sent and bulk headers. Such an email is
 * kept as 'automated', so it never stands in for the team's own answer.
 */
export function sentByMachine(h: Map<string, string>): boolean {
  return isAutoReply(h) || h.has("list-unsubscribe") || h.has("list-id");
}

/**
 * An email sent from Gmail as info@ (not through Spiral OS) counts as contact only when it is plainly
 * someone on the team answering this lead: it answers an email of theirs (in that thread, or naming
 * it, and sent after it), it goes to that address alone, and it carries none of automated mail's
 * marks. Everything sent as info@ lands in Gmail's Sent the same way (HighLevel's and Zaps' emails,
 * a mail merge, a first email nobody can vouch for), so anything less stays in the conversation
 * without moving the card.
 */
export async function answersThem(
  tx: Tx,
  o: { personId: string; headers: Map<string, string>; threadId: string; refs: string[]; at: Date; mailAddress: string },
): Promise<boolean> {
  const h = o.headers;
  if (sentByMachine(h)) return false;
  const recipients = ["to", "cc", "bcc"].flatMap((k) => addressList(h.get(k)));
  if (recipients.some((a) => a === null)) return false;
  const others = new Set(recipients.map((a) => a!.address).filter((a) => a !== o.mailAddress.toLowerCase()));
  if (others.size !== 1) return false;
  const [to] = others;
  const theirs = await tx.query(
    `select 1 from spiral.messages
      where person_id = $1 and channel = 'email' and direction = 'in' and not is_auto_reply and lower(from_address) = $2
        and (thread_key = $3 or rfc_message_id = any($4::text[])) and created_at < $5::timestamptz
      limit 1`,
    [o.personId, to, o.threadId, o.refs, o.at.toISOString()],
  );
  return theirs.length > 0;
}

/**
 * A reply typed in Gmail that answers them (`answersThem`): contact made then, and New moves to
 * Contacted. A lead taken off the board is left as it is.
 */
async function countGmailReply(tx: Tx, personId: string, at: Date) {
  const [p] = await tx.query<{ stage: string }>(
    `update spiral.people set first_contacted_at = least(coalesce(first_contacted_at, $2::timestamptz), $2::timestamptz),
            last_contacted_at = greatest(coalesce(last_contacted_at, $2::timestamptz), $2::timestamptz), updated_at = now()
      where id = $1 and removed_at is null returning stage`,
    [personId, at.toISOString()],
  );
  if (!p) return;
  await emit(tx, { type: "contact.made", personId, data: { channel: "email", via: "gmail" }, at });
  if (p.stage !== "new") return;
  const move = { from: "new", to: "contacted", reason: "gmail_reply" };
  await emit(tx, { type: "stage.changed", personId, data: move, at });
  await tx.query("update spiral.people set stage = 'contacted', stage_changed_at = now() where id = $1", [personId]);
  await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, null, 'stage', $2::jsonb)", [personId, JSON.stringify(move)]);
}

async function importOne(deps: { db: Db; mailbox: Mailbox; mailAddress: string }, id: string): Promise<"stored" | "bounced" | "skipped"> {
  const { db, mailbox } = deps;
  const meta = await mailbox.metadata(id);
  const labels = new Set(meta.labelIds ?? []);
  if (labels.has("DRAFT") || labels.has("SPAM") || labels.has("TRASH")) return "skipped";
  const h = headerMap(meta.payload?.headers);
  const sender = parseAddress(h.get("from"));
  if (!sender) return "skipped";
  // Mail info@ sent itself carries Gmail's SENT label. One that only says it's from info@ (anyone
  // can write that) counts as ours only when Gmail confirmed it (DMARC/DKIM/SPF); else it's skipped,
  // never shown as Spiral NY's own words or as the lead's.
  const fromUs = sender.address === deps.mailAddress;
  if (fromUs && !labels.has("SENT") && !verifiedSender(meta.payload?.headers ?? [], [deps.mailAddress]).verified) return "skipped";
  const outgoing = labels.has("SENT") || fromUs;

  if (!outgoing && (BOUNCE_FROM.test(sender.address) || h.has("x-failed-recipients"))) {
    return (await handleBounce(deps, meta, h)) ? "bounced" : "skipped";
  }

  // An email Spiral OS sent itself (its Message-ID is ours): settle that message (a send whose
  // answer was lost, a crash before it was written) instead of storing a second copy.
  const messageId = h.get("message-id") ?? null;
  if (outgoing && messageId) {
    const settled = await db.transaction(async (tx) => {
      const [mine] = await tx.query<{ id: string; person_id: string | null; sender_id: string | null; purpose: string; was: string }>(
        `update spiral.messages m set provider = 'gmail', provider_id = $2, thread_key = coalesce(m.thread_key, $3),
                status = case when m.status in ('sending', 'unknown') then 'sent' else m.status end,
                sent_at = coalesce(m.sent_at, now()), error = case when m.status in ('sending', 'unknown') then null else m.error end, updated_at = now()
           from (select id, status as was from spiral.messages where channel = 'email' and direction = 'out' and rfc_message_id = $1 limit 1 for update) o
          where m.id = o.id and (m.provider_id is null or m.provider_id = $2)
          returning m.id, m.person_id, m.sender_id, m.purpose, o.was`,
        [messageId, id, meta.threadId],
      );
      if (!mine) return false;
      if (mine.was === "sending" || mine.was === "unknown") await countAsContact(tx, { person_id: mine.person_id, sender_id: mine.sender_id, purpose: mine.purpose as never, channel: "email" });
      return true;
    });
    if (settled) return "skipped";
  }

  const refs = [...idsIn(h.get("in-reply-to")), ...idsIn(h.get("references"))];
  let person: PersonRef | null = null;
  if (outgoing) {
    const to = firstAddress(h.get("to"));
    if (to) person = await personByEmail(db, to.address);
  } else {
    person = await personByEmail(db, sender.address);
  }
  person ??= await personByThread(db, meta.threadId, refs);
  if (!person) return "skipped";
  // The same email a second time: sent to info@ and to an address that passes mail on to info@
  // (support@, when it's a group info@ is in, for the signed documents), Gmail can keep both
  // copies. The conversation shows it once, and it counts as one reply.
  if (!outgoing && messageId) {
    const [seen] = await db.query<{ id: string; is_auto_reply: boolean; created_at: Date | string }>(
      `select id, is_auto_reply, created_at from spiral.messages
        where person_id = $1 and channel = 'email' and direction = 'in' and rfc_message_id = $2
        order by is_auto_reply, created_at limit 1`,
      [person.id, messageId],
    );
    if (seen) {
      // The copy kept first looked automatic (a list's headers) but this one is them writing: it's
      // their reply after all, so it's unread and stops what stops on a reply.
      if (seen.is_auto_reply && !isAutoReply(h)) {
        await db.transaction(async (tx) => {
          const [made] = await tx.query("update spiral.messages set is_auto_reply = false, read_at = null where id = $1 and is_auto_reply returning id", [seen.id]);
          if (made) await emit(tx, { type: "message.received", personId: person!.id, data: { channel: "email", messageId: seen.id }, at: new Date(seen.created_at) });
        });
      }
      return "skipped";
    }
  }

  const full: GmailFullMessage = await mailbox.full(id);
  const read = readPayload(full.payload);
  const text = read.text ?? (read.html ? htmlToText(read.html) : "");
  const auto = !outgoing && isAutoReply(read.headers.size ? read.headers : h);
  const at = full.internalDate ? new Date(Number(full.internalDate)) : new Date();
  const to = firstAddress(h.get("to"));

  const headers = read.headers.size ? read.headers : h;
  // Sent as info@ from outside Spiral OS: by a machine (a drip, a Zap, a mail merge), it's automated
  // mail, never the team's answer.
  const purpose = outgoing && sentByMachine(headers) ? "automated" : "conversation";

  return db.transaction(async (tx) => {
    const [row] = await tx.query<{ id: string }>(
      `insert into spiral.messages
         (person_id, channel, direction, status, purpose, from_address, from_name, to_address, subject, body_text, body_html, snippet,
          thread_key, rfc_message_id, in_reply_to, references_header, provider, provider_id, is_auto_reply, read_at, sent_at, created_at,
          sent_outside)
       values ($1, 'email', $2, $3, $19, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'gmail', $15, $16,
               $17::timestamptz, $18::timestamptz, $18::timestamptz, $2::text = 'out')
       on conflict (provider, provider_id) where provider_id is not null do nothing
       returning id`,
      [
        person!.id,
        outgoing ? "out" : "in",
        outgoing ? "sent" : "received",
        sender.address,
        sender.name,
        to?.address ?? deps.mailAddress,
        h.get("subject") ?? null,
        text,
        read.html,
        snippetOf(newPart(text)),
        meta.threadId,
        h.get("message-id") ?? null,
        h.get("in-reply-to") ?? null,
        h.get("references") ?? null,
        id,
        auto,
        // Our own sends and automatic replies don't need reading.
        outgoing || auto ? at.toISOString() : null,
        at.toISOString(),
        purpose,
      ],
    );
    if (!row) return "skipped";
    // Their reply (not an out-of-office) stops automations that stop on a reply.
    if (!outgoing && !auto) await emit(tx, { type: "message.received", personId: person!.id, data: { channel: "email", messageId: row.id }, at });
    // A reply the team typed in Gmail counts as contact only when it plainly answers them.
    if (outgoing && (await answersThem(tx, { personId: person!.id, headers, threadId: meta.threadId, refs, at, mailAddress: deps.mailAddress }))) {
      await countGmailReply(tx, person!.id, at);
    }
    for (const a of read.attachments) {
      await tx.query(
        "insert into spiral.message_attachments (message_id, filename, content_type, size_bytes, provider_ref) values ($1, $2, $3, $4, $5)",
        [row.id, a.filename, a.contentType, a.size, a.attachmentId],
      );
    }
    return "stored";
  });
}

/**
 * What a mail server's report says (RFC 3464's Action and Status, or the words Gmail and others use):
 *  - "delayed": a temporary problem, still being retried (Gmail's "Delivery incomplete"): nothing to do;
 *  - "address": the address doesn't take mail (5.1.x, 5.2.1, "address not found"): an opt-out;
 *  - "refused": failed for another reason (a policy or spam block, 5.7.x): not delivered, no opt-out;
 *  - "unknown": a failure that says no more (an X-Failed-Recipients header alone): treated as an address.
 */
export function bounceKind(subject: string, text: string): "delayed" | "address" | "refused" | "unknown" {
  const action = /^\s*Action:\s*(\w+)/im.exec(text)?.[1]?.toLowerCase();
  // RFC 3464's Status line; else the code in the server's own reply ("550 5.7.1 ...").
  const status = /^\s*Status:\s*([245])\.(\d{1,3})\.(\d{1,3})/im.exec(text) ?? /\b[45]\d\d[ -]([245])\.(\d{1,3})\.(\d{1,3})\b/.exec(text);
  if (action === "delayed" || action === "relayed" || action === "delivered" || action === "expanded") return "delayed";
  if (status?.[1] === "4") return "delayed";
  if (!action && !status && (/\bdelay(ed)?\b/i.test(subject) || /temporary problem|will (keep trying|retry)|delivery incomplete/i.test(text))) return "delayed";
  if (status?.[1] === "2") return "delayed";
  // Every permanent code it gives (the Status line and the server's own reply can differ: "Status:
  // 5.0.0" over "550 5.1.1 user unknown"). RFC 3463: X.1.x is the address (unknown mailbox, bad
  // domain, moved), 5.2.1 a disabled mailbox; any other but the empty 5.0.0 says it was refused for
  // another reason (5.7.1 a policy or spam block), whatever words come with it: Postfix words a
  // block "Recipient address rejected: Access denied".
  const codes = [...text.matchAll(/(?:^[ \t]*Status:[ \t]*|\b5\d\d[ -])5\.(\d{1,3})\.(\d{1,3})\b/gim)].map((m) => [m[1], m[2]]);
  if (codes.some(([s, d]) => s === "1" || (s === "2" && d === "1"))) return "address";
  if (codes.some(([s, d]) => s !== "0" || d !== "0")) return "refused";
  if (/address (was )?not found|address could(n't| not) be found|does ?n[o']t exist|user (is )?unknown|unknown user|no such (user|mailbox|recipient)|mailbox (is )?unavailable|invalid recipient|recipient address rejected/i.test(text)) return "address";
  if (status?.[1] === "5" || action === "failed") return "refused";
  return "unknown";
}

/**
 * A bounce: the addresses it names that Spiral OS emailed become opt-outs ("the email bounced"),
 * and the email that bounced is marked as not delivered. Anyone can send info@ something that looks
 * like a bounce, so it only counts for an email it's really about: one in the same Gmail thread (Gmail
 * files a bounce with the email it returns), or one whose Message-ID it quotes. A delay report changes
 * nothing; a refusal that isn't about the address marks the email not delivered without an opt-out.
 */
async function handleBounce(deps: { db: Db; mailbox: Mailbox }, meta: GmailFullMessage, h: Map<string, string>): Promise<boolean> {
  const named = (h.get("x-failed-recipients") ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const read = readPayload((await deps.mailbox.full(meta.id)).payload);
  // The machine-readable report first: its Action and Status lines say what happened.
  const text = `${read.deliveryStatus ?? ""}\n${read.text ?? ""}\n${read.html ? htmlToText(read.html) : ""}`;
  const kind = bounceKind(h.get("subject") ?? "", text);
  if (kind === "delayed") return true; // handled: a mail server's note, not a lead's message
  const candidates = named.length ? named : [...new Set(text.toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g) ?? [])];
  if (!candidates.length) return false;
  const refs = [...idsIn(h.get("in-reply-to")), ...idsIn(h.get("references")), ...idsIn(text)];
  return deps.db.transaction(async (tx) => {
    // Only addresses Spiral OS actually emailed in the last two weeks, in the email this bounce is
    // about: a bounce can't opt out anyone else.
    const hits = await tx.query<{ id: string; to_address: string; person_id: string | null }>(
      `select distinct on (to_address) id, to_address, person_id from spiral.messages
        where channel = 'email' and direction = 'out' and status in ('sent', 'delivered')
          and to_address = any($1::text[]) and sent_at > now() - interval '14 days'
          and (thread_key = $2 or rfc_message_id = any($3::text[]))
        order by to_address, sent_at desc`,
      [candidates, meta.threadId, refs],
    );
    for (const hit of hits) {
      // Only a bounce that's clearly about the address opts it out; one that can't be read is treated
      // like a refusal (not delivered), so a lead is never blocked on a guess.
      if (kind === "refused" || kind === "unknown") {
        // Not the address: their server refused this email (a policy or spam block). Not delivered,
        // and nothing else changes (the next email may well get through).
        await tx.query("update spiral.messages set status = 'failed', error = $2, error_code = 'refused', updated_at = now() where id = $1", [
          hit.id,
          "Their mail server refused this email (often a spam or policy block). Nothing else was changed.",
        ]);
        continue;
      }
      await tx.query("update spiral.messages set status = 'failed', error = $2, error_code = 'bounced', updated_at = now() where id = $1", [
        hit.id,
        "The email bounced: the address doesn't accept mail.",
      ]);
      await suppress(tx, { channel: "email", address: hit.to_address, reason: "bounced", personId: hit.person_id });
    }
    return hits.length > 0;
  });
}
