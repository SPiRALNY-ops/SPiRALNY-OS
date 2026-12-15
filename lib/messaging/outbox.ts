/**
 * The send pipeline. Every email and text, from a person or an automation, goes through here:
 *
 *   queue  -> a "queued" row, with the final words already written (merge fields filled).
 *   claim  -> in one transaction: lock the due rows (skip locked, so two servers never take the
 *             same one), run the send gate on each, and mark the ones that may go "sending".
 *             That transaction commits BEFORE Gmail or Twilio is called.
 *   send   -> call the provider, outside any transaction.
 *   record -> a new transaction writes what happened.
 *
 * If the server dies between send and record, the row stays "sending"; the reconciler asks the
 * provider whether it went (Gmail by Message-ID, Twilio by its message list) and never sends it
 * again on its own. A message that can't be confirmed either way becomes "unknown", for a person
 * to decide. Only failures that prove nothing was sent (rate limits, access not set up) are tried
 * again, a few times, later.
 */
import { emit } from "@/lib/automations/events";
import { randomUUID } from "node:crypto";
import type { Db } from "@/lib/db/types";
import { allowlist, effectiveModes, readSettings, type Ceiling } from "./settings";
import { decide, type GateDecision } from "./gate";
import { SendFailure, type OutgoingEmail, type Providers, type SendOutcome } from "./providers";
import { snippetOf } from "./render";
import { unsubscribeToken, unsubscribeUrls } from "./unsubscribe";
import type { Channel, MessageStatus, Purpose, QuietPolicy } from "./types";

type Tx = Pick<Db, "query">;

export type QueueInput = {
  personId: string | null;
  channel: Channel;
  purpose: Purpose;
  /** Normalized: a lower-case email or an E.164 phone. */
  to: string;
  toName?: string | null;
  fromAddress?: string | null;
  fromName?: string | null;
  subject?: string | null;
  bodyText: string;
  bodyHtml?: string | null;
  senderId: string | null;
  sendAfter?: Date | null;
  maxLateAt?: Date | null;
  quietHours?: QuietPolicy;
  templateId?: string | null;
  threadKey?: string | null;
  inReplyTo?: string | null;
  references?: string | null;
  /** Where replies go, when not to From (an automation's email: the agreement and W-9 back to info@ and support@). */
  replyTo?: string[] | null;
  automationRunId?: string | null;
  automationStep?: string | null;
  newsletterId?: string | null;
  /** Set when the id must be known before queueing (an unsubscribe link inside the body). */
  id?: string;
};

/** A Message-ID of our own, on the sending domain: "<uuid@spiralny.com>". */
export const rfcMessageIdFor = (id: string, fromAddress: string) => `<${id}@${fromAddress.split("@")[1] ?? "spiralny.com"}>`;

export async function queueMessage(tx: Tx, m: QueueInput): Promise<string> {
  const id = m.id ?? randomUUID();
  const rfc = m.channel === "email" && m.fromAddress ? rfcMessageIdFor(id, m.fromAddress) : null;
  await tx.query(
    `insert into spiral.messages
       (id, person_id, channel, direction, status, purpose, from_address, to_address, from_name, subject, body_text, body_html,
        snippet, thread_key, rfc_message_id, in_reply_to, references_header, sender_id, automation_run_id, automation_step,
        template_id, quiet_hours, send_after, max_late_at, newsletter_id, reply_to)
     values ($1, $2, $3, 'out', 'queued', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
             coalesce($21::timestamptz, now()), $22::timestamptz, $23, $24::text[])`,
    [
      id,
      m.personId,
      m.channel,
      m.purpose,
      m.fromAddress ?? null,
      m.to,
      m.fromName ?? null,
      m.subject ?? null,
      m.bodyText,
      m.bodyHtml ?? null,
      snippetOf(m.bodyText),
      m.threadKey ?? null,
      rfc,
      m.inReplyTo ?? null,
      m.references ?? null,
      m.senderId,
      m.automationRunId ?? null,
      m.automationStep ?? null,
      m.templateId ?? null,
      m.quietHours ?? "defer",
      m.sendAfter?.toISOString() ?? null,
      m.maxLateAt?.toISOString() ?? null,
      m.newsletterId ?? null,
      m.channel === "email" && m.replyTo?.length ? m.replyTo : null,
    ],
  );
  return id;
}

export type DispatchDeps = {
  db: Db;
  providers: Providers;
  ceiling: Ceiling;
  envAllowlist?: string;
  timeZone: string;
  now?: () => Date;
  /** For unsubscribe links (automated and marketing email). */
  appUrl: string | null;
  encryptionKey: Buffer | null;
  /** Reads a stored attachment (the team's own files): null when it isn't there. */
  readFile?: (path: string) => Promise<Buffer | null>;
};

type Row = {
  id: string;
  person_id: string | null;
  channel: Channel;
  purpose: Purpose;
  status: MessageStatus;
  from_address: string | null;
  to_address: string;
  from_name: string | null;
  subject: string | null;
  body_text: string;
  body_html: string | null;
  thread_key: string | null;
  rfc_message_id: string | null;
  in_reply_to: string | null;
  references_header: string | null;
  reply_to: string[] | null;
  sender_id: string | null;
  quiet_hours: QuietPolicy;
  max_late_at: Date | string | null;
  attempts: number;
  claimed_at: Date | string | null;
  person_removed_at: Date | string | null;
  to_name: string | null;
};

const ROW_SELECT = `m.id, m.person_id, m.channel, m.purpose, m.status, m.from_address, m.to_address, m.from_name, m.subject, m.body_text,
  m.body_html, m.thread_key, m.rfc_message_id, m.in_reply_to, m.references_header, m.reply_to, m.sender_id, m.quiet_hours,
  m.max_late_at, m.attempts, m.claimed_at, p.removed_at as person_removed_at, p.full_name as to_name`;

/** How many times a message that certainly didn't go out is tried (rate limits, access not set up yet). */
export const MAX_ATTEMPTS = 5;
const RETRY_MINUTES = [1, 5, 15, 30, 60];
/** How often a message for a channel that isn't connected yet looks again. */
const NOT_CONNECTED_WAIT_MINUTES = 5;

export type Applied = { id: string; decision: GateDecision["action"]; reason?: string };

/**
 * Locks due messages and applies the gate. Returns the ones now marked "sending" (committed),
 * and what happened to the rest.
 */
async function claim(deps: DispatchDeps, opts: { onlyId?: string; batch: number }): Promise<{ toSend: Row[]; applied: Applied[] }> {
  const now = (deps.now ?? (() => new Date()))();
  return deps.db.transaction(async (tx) => {
    const settings = await readSettings(tx);
    if (settings.paused) return { toSend: [], applied: [] };
    const modes = effectiveModes(deps.ceiling, settings);
    const params: unknown[] = [now.toISOString(), opts.batch];
    if (opts.onlyId) params.push(opts.onlyId);
    const rows = await tx.query<Row>(
      `select ${ROW_SELECT}
         from spiral.messages m left join spiral.people p on p.id = m.person_id
        where m.status = 'queued' and m.send_after <= $1::timestamptz ${opts.onlyId ? "and m.id = $3" : ""}
        order by m.send_after, m.created_at
        limit $2
        for update of m skip locked`,
      params,
    );
    if (!rows.length) return { toSend: [], applied: [] };

    const allowed = await allowlist(tx, deps.envAllowlist, settings);
    const [{ n: sentToday }] = await tx.query<{ n: number }>(
      `select count(*)::int as n from spiral.messages
        where channel = 'email' and direction = 'out' and status in ('sending', 'sent', 'delivered', 'unknown')
          and claimed_at > $1::timestamptz - interval '24 hours'`,
      [now.toISOString()],
    );
    let emailsClaimed = 0;
    const toSend: Row[] = [];
    const applied: Applied[] = [];
    for (const row of rows) {
      const [sup] = await tx.query<{ reason: string }>("select reason from spiral.suppressions where channel = $1 and address = $2", [
        row.channel,
        row.to_address,
      ]);
      const gate = decide({
        channel: row.channel,
        purpose: row.purpose,
        to: row.to_address,
        mode: modes[row.channel],
        allowlisted: allowed.has(row.to_address),
        suppressed: (sup?.reason as never) ?? null,
        personRemoved: Boolean(row.person_removed_at),
        quietPolicy: row.quiet_hours,
        quietHours: settings.quietHours,
        timeZone: deps.timeZone,
        now,
        maxLateAt: row.max_late_at ? new Date(row.max_late_at) : null,
        sentLast24h: sentToday + emailsClaimed,
        dailyCap: settings.emailDailyCap,
      });
      // Allowed, but the channel isn't connected yet: it waits (without using up a try) and says why.
      const decision: GateDecision =
        gate.action === "send" && !deps.providers[row.channel]
          ? {
              action: "defer",
              until: new Date(now.getTime() + NOT_CONNECTED_WAIT_MINUTES * 60_000),
              reason: row.channel === "email" ? "Email isn't connected yet (see Settings)." : "Texting isn't connected yet (see Settings).",
            }
          : gate;
      if (decision.action === "send") {
        await tx.query(
          "update spiral.messages set status = 'sending', claimed_at = $2::timestamptz, attempts = attempts + 1, error = null, error_code = null, updated_at = now() where id = $1",
          [row.id, now.toISOString()],
        );
        if (row.channel === "email") emailsClaimed++;
        toSend.push({ ...row, attempts: row.attempts + 1, claimed_at: now });
        applied.push({ id: row.id, decision: "send" });
        // One "sending" at a time: a server stopped mid-batch never leaves messages it hadn't even
        // tried marked as sent-or-not (the rest stay queued for the next claim).
        break;
      } else if (decision.action === "defer") {
        await tx.query("update spiral.messages set send_after = $2::timestamptz, error = $3, updated_at = now() where id = $1", [
          row.id,
          decision.until.toISOString(),
          decision.reason,
        ]);
        applied.push({ id: row.id, decision: "defer", reason: decision.reason });
      } else {
        await tx.query("update spiral.messages set status = $2, error = $3, error_code = $4, updated_at = now() where id = $1", [
          row.id,
          decision.action === "hold" ? "held" : "canceled",
          decision.reason,
          decision.action === "cancel" ? decision.code : null,
        ]);
        applied.push({ id: row.id, decision: decision.action, reason: decision.reason });
      }
    }
    return { toSend, applied };
  });
}

async function outgoingEmail(deps: DispatchDeps, row: Row): Promise<OutgoingEmail> {
  const attachments = await deps.db.query<{ filename: string; content_type: string; storage_path: string | null }>(
    "select filename, content_type, storage_path from spiral.message_attachments where message_id = $1 order by created_at",
    [row.id],
  );
  if (attachments.length && !deps.readFile) throw new SendFailure("Attachments can't be read on this server.", "retry");
  // Read before anything is sent: a storage hiccup is tried again; a file that's gone never will be.
  const files = await Promise.all(
    attachments.map(async (a) => {
      let content: Buffer | null = null;
      try {
        content = a.storage_path ? await deps.readFile!(a.storage_path) : null;
      } catch (error) {
        if (error instanceof SendFailure) throw error;
        throw new SendFailure(`The file “${a.filename}” couldn't be read just now.`, "retry");
      }
      if (!content) throw new SendFailure(`The file “${a.filename}” it carries is missing, so it wasn't sent.`, "rejected", "file_missing");
      return { filename: a.filename, contentType: a.content_type, content };
    }),
  );
  const unsubscribe =
    (row.purpose === "automated" || row.purpose === "marketing") && deps.appUrl && deps.encryptionKey
      ? unsubscribeUrls(deps.appUrl, unsubscribeToken(row.id, deps.encryptionKey))
      : null;
  return {
    rfcMessageId: row.rfc_message_id ?? rfcMessageIdFor(row.id, row.from_address ?? deps.providers.email!.address),
    from: { name: row.from_name, address: row.from_address ?? deps.providers.email!.address },
    to: { name: row.to_name, address: row.to_address },
    subject: row.subject ?? "",
    text: row.body_text,
    html: row.body_html ?? row.body_text,
    threadKey: row.thread_key,
    inReplyTo: row.in_reply_to,
    references: row.references_header,
    replyTo: (row.reply_to ?? []).map((address) => ({ address })),
    listUnsubscribe: unsubscribe ? { url: unsubscribe.oneClick } : null,
    attachments: files,
  };
}

async function sendOne(deps: DispatchDeps, row: Row): Promise<SendOutcome> {
  if (row.channel === "email") {
    if (!deps.providers.email) throw new SendFailure("Email isn't connected yet (see Settings).", "retry", "not_connected");
    return deps.providers.email.send(await outgoingEmail(deps, row));
  }
  if (!deps.providers.sms) throw new SendFailure("Texting isn't connected yet (see Settings).", "retry", "not_connected");
  return deps.providers.sms.send({ id: row.id, to: row.to_address, body: row.body_text });
}

/**
 * A person on the team reached the lead (a message of theirs went, or a call of theirs connected):
 * the first one is the first contact, and moves a New lead to Contacted. A reply typed in Gmail
 * counts by its own rule (`answersThem` in inbound.ts).
 */
export async function countAsContact(tx: Tx, row: Pick<Row, "person_id" | "sender_id" | "purpose"> & { channel: Row["channel"] | "call" }) {
  if (!row.person_id || !row.sender_id || row.purpose !== "conversation") return;
  const [p] = await tx.query<{ stage: string }>(
    `update spiral.people set first_contacted_at = coalesce(first_contacted_at, now()), last_contacted_at = now(), updated_at = now()
      where id = $1 returning stage`,
    [row.person_id],
  );
  await emit(tx, { type: "contact.made", personId: row.person_id, data: { channel: row.channel }, actorId: row.sender_id });
  if (p?.stage === "new") {
    await emit(tx, { type: "stage.changed", personId: row.person_id, data: { from: "new", to: "contacted", reason: "message" }, actorId: row.sender_id });
    await tx.query("update spiral.people set stage = 'contacted', stage_changed_at = now() where id = $1", [row.person_id]);
    await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, $2, 'stage', $3::jsonb)", [
      row.person_id,
      row.sender_id,
      JSON.stringify({ from: "new", to: "contacted", reason: "message" }),
    ]);
  }
}

/**
 * An opt-out: nothing is sent there again. One already on the list stays as it is, except an opt-out
 * copied from HighLevel, which a real one (a STOP, an unsubscribe, the team) replaces: HighLevel
 * lifting its own flag later must never undo what the person asked for here.
 */
export async function suppress(
  tx: Tx,
  s: {
    channel: "email" | "sms" | "call";
    address: string;
    reason: string;
    detail?: string | null;
    actorId?: string | null;
    personId?: string | null;
    /** The message the opt-out came from (an unsubscribe link), so a newsletter can count its own. */
    messageId?: string | null;
  },
): Promise<boolean> {
  const rows = await tx.query(
    `insert into spiral.suppressions (channel, address, reason, detail, created_by, message_id) values ($1, $2, $3, $4, $5, $6)
     on conflict (channel, address) do update
       set reason = excluded.reason, detail = excluded.detail, created_by = excluded.created_by, message_id = excluded.message_id
       where spiral.suppressions.reason = 'imported' and excluded.reason <> 'imported'
     returning address`,
    [s.channel, s.address, s.reason, s.detail ?? null, s.actorId ?? null, s.messageId ?? null],
  );
  if (rows.length && s.personId) {
    // Stops automations that stop on an opt-out (an imported opt-out never starts one).
    await emit(tx, { type: "opted_out", personId: s.personId, data: { channel: s.channel, reason: s.reason }, actorId: s.actorId ?? null, starts: s.reason !== "imported" });
    await tx.query("insert into spiral.lead_events (person_id, actor_id, kind, data) values ($1, $2, 'opted_out', $3::jsonb)", [
      s.personId,
      s.actorId ?? null,
      JSON.stringify({ channel: s.channel, reason: s.reason }),
    ]);
  }
  return rows.length > 0;
}

async function record(deps: DispatchDeps, row: Row, result: { ok: true; outcome: SendOutcome } | { ok: false; failure: SendFailure }) {
  const provider = row.channel === "email" ? "gmail" : "twilio";
  await deps.db.transaction(async (tx) => {
    if (result.ok) {
      // The mail import may already hold a copy of this very email (same Message-ID) under the
      // provider's id; the copy goes, so the one message keeps its history and nothing shows twice.
      if (row.channel === "email" && row.rfc_message_id) {
        await tx.query(
          "delete from spiral.messages where provider = $1 and provider_id = $2 and id <> $3 and rfc_message_id = $4 and direction = 'out'",
          [provider, result.outcome.providerId, row.id, row.rfc_message_id],
        );
      }
      // A Twilio delivery report can arrive before this is written; it left its word in
      // provider_status (see applySmsStatus). The furthest word wins, that or the send's own (a
      // reconcile's is Twilio's word now): a final one (delivered, undelivered) is never undone.
      const [cur] = await tx.query<{ provider_status: string | null }>("select provider_status from spiral.messages where id = $1 for update", [row.id]);
      const word = furthestReport(cur?.provider_status ?? null, result.outcome.providerStatus ?? null);
      const [updated] = await tx.query<{ status: MessageStatus; error_code: string | null }>(
        `update spiral.messages set
                status = case when $5::text = 'delivered' then 'delivered'
                              when $5::text in ('undelivered', 'failed') then 'failed' else 'sent' end,
                provider = $2, provider_id = $3, thread_key = coalesce($4, thread_key),
                provider_status = $5::text, sent_at = now(),
                delivered_at = case when $5::text = 'delivered' then now() end,
                error = case when $5::text in ('undelivered', 'failed') then coalesce(error, 'The carrier didn''t deliver it.') end,
                error_code = case when $5::text in ('undelivered', 'failed') then error_code end,
                updated_at = now()
          where id = $1 and status in ('sending', 'unknown') returning status, error_code`,
        [row.id, provider, result.outcome.providerId, result.outcome.threadKey ?? null, word],
      );
      if (updated && updated.status !== "failed") await countAsContact(tx, row);
      if (updated?.status === "failed" && updated.error_code === "21610") {
        await suppress(tx, { channel: "sms", address: row.to_address, reason: "stop", detail: "Twilio error 21610", personId: row.person_id });
      }
      return;
    }
    const f = result.failure;
    if (f.kind === "ambiguous") {
      await tx.query("update spiral.messages set status = 'unknown', error = $2, error_code = $3, updated_at = now() where id = $1 and status = 'sending'", [
        row.id,
        f.message,
        f.code,
      ]);
    } else if (f.kind === "retry" && row.attempts < MAX_ATTEMPTS) {
      const wait = RETRY_MINUTES[Math.min(row.attempts - 1, RETRY_MINUTES.length - 1)];
      await tx.query(
        `update spiral.messages set status = 'queued', send_after = $5::timestamptz + make_interval(mins => $2), error = $3, error_code = $4, updated_at = now()
          where id = $1 and status = 'sending'`,
        [row.id, wait, f.message, f.code, ((deps.now ?? (() => new Date()))()).toISOString()],
      );
    } else {
      await tx.query("update spiral.messages set status = 'failed', provider = $4, error = $2, error_code = $3, updated_at = now() where id = $1 and status = 'sending'", [
        row.id,
        f.message,
        f.code,
        provider,
      ]);
      if (row.channel === "sms" && f.code === "21610") {
        await suppress(tx, { channel: "sms", address: row.to_address, reason: "stop", detail: "Twilio error 21610", personId: row.person_id });
      }
    }
  });
}

export type DispatchSummary = { sent: number; failed: number; held: number; canceled: number; deferred: number; unknown: number; retrying: number };

/**
 * Sends what's due, a batch at a time, until nothing is due or the time budget runs out. With
 * `onlyId`, sends just that message (a person pressing Send waits for this one).
 */
export async function dispatch(deps: DispatchDeps, opts: { onlyId?: string; budgetMs?: number; batch?: number } = {}): Promise<DispatchSummary> {
  const summary: DispatchSummary = { sent: 0, failed: 0, held: 0, canceled: 0, deferred: 0, unknown: 0, retrying: 0 };
  const started = Date.now();
  const budget = opts.budgetMs ?? 20_000;
  do {
    const { toSend, applied } = await claim(deps, { onlyId: opts.onlyId, batch: opts.onlyId ? 1 : (opts.batch ?? 10) });
    for (const a of applied) {
      if (a.decision === "hold") summary.held++;
      else if (a.decision === "cancel") summary.canceled++;
      else if (a.decision === "defer") summary.deferred++;
    }
    if (!applied.length) break;
    for (const row of toSend) {
      try {
        const outcome = await sendOne(deps, row);
        await record(deps, row, { ok: true, outcome });
        summary.sent++;
      } catch (error) {
        const failure = error instanceof SendFailure ? error : new SendFailure(String((error as Error)?.message ?? error), "ambiguous");
        await record(deps, row, { ok: false, failure });
        if (failure.kind === "ambiguous") summary.unknown++;
        else if (failure.kind === "retry" && row.attempts < MAX_ATTEMPTS) summary.retrying++;
        else summary.failed++;
      }
    }
    if (opts.onlyId) break;
  } while (Date.now() - started < budget);
  return summary;
}

/** How long a "sending" message is left alone before the reconciler checks on it. */
export const STUCK_AFTER_MS = 3 * 60_000;
/** How long the reconciler keeps checking an unconfirmed message. */
export const CHECK_UNKNOWN_FOR_MS = 60 * 60_000;

/**
 * Settles messages whose fate isn't known: "sending" for too long (the server stopped mid-send)
 * and "unknown" (a timeout). Asks the provider; found means sent. Never sends anything.
 */
export async function reconcile(deps: DispatchDeps): Promise<{ confirmed: number; unknown: number }> {
  const now = (deps.now ?? (() => new Date()))();
  const rows = await deps.db.query<Row>(
    `select ${ROW_SELECT} from spiral.messages m left join spiral.people p on p.id = m.person_id
      where (m.status = 'sending' and m.claimed_at < $1::timestamptz)
         or (m.status = 'unknown' and m.claimed_at > $2::timestamptz)
      order by m.claimed_at limit 20`,
    [new Date(now.getTime() - STUCK_AFTER_MS).toISOString(), new Date(now.getTime() - CHECK_UNKNOWN_FOR_MS).toISOString()],
  );
  let confirmed = 0;
  let unknown = 0;
  for (const row of rows) {
    let found: SendOutcome | null = null;
    try {
      if (row.channel === "email" && deps.providers.email && row.rfc_message_id) found = await deps.providers.email.findSent(row.rfc_message_id);
      if (row.channel === "sms" && deps.providers.sms) {
        found = await deps.providers.sms.findSent({ to: row.to_address, body: row.body_text, since: new Date(row.claimed_at!) });
        // Texts are found by their words, so a copy that's already another message's (a "Send
        // again" of the same words) isn't this one.
        if (found) {
          const [taken] = await deps.db.query("select 1 from spiral.messages where provider = 'twilio' and provider_id = $1 and id <> $2 limit 1", [
            found.providerId,
            row.id,
          ]);
          if (taken) found = null;
        }
      }
    } catch {
      // The provider couldn't be asked right now; the next run tries again.
      continue;
    }
    if (found) {
      try {
        await record(deps, row, { ok: true, outcome: found });
        confirmed++;
      } catch (error) {
        // One message that can't be written never holds up the others (or the mail import after).
        console.error(`Reconcile: couldn't record message ${row.id}:`, error);
      }
    } else if (row.status === "sending") {
      await deps.db.query(
        "update spiral.messages set status = 'unknown', error = $2, updated_at = now() where id = $1 and status = 'sending'",
        [row.id, "Spiral OS stopped while sending this and couldn't confirm it went out."],
      );
      unknown++;
    }
  }
  return { confirmed, unknown };
}

const RANK: Partial<Record<MessageStatus, number>> = { sending: 1, unknown: 1, sent: 2, delivered: 3, failed: 3 };

/** Twilio's word for a text, by how far it got: a final one (delivered, undelivered, failed) stays. */
const reportRank = (s: string | null) => (s === null ? 0 : s === "delivered" || s === "undelivered" || s === "failed" ? 3 : s === "sent" ? 2 : 1);
/** Of the word kept and a newer one, the one that got further (reports can arrive out of order). */
export const furthestReport = (kept: string | null, fresh: string | null) => (reportRank(fresh) > reportRank(kept) ? fresh : kept);

/**
 * Twilio's delivery reports (they can arrive out of order, and even before our own record of the
 * send is written): the status only ever moves forward.
 */
export async function applySmsStatus(
  db: Db,
  r: { messageId: string; sid: string; status: string; errorCode: string | null; errorLabel: string | null },
): Promise<void> {
  await db.transaction(async (tx) => {
    const [m] = await tx.query<{
      status: MessageStatus;
      provider_id: string | null;
      provider_status: string | null;
      to_address: string;
      person_id: string | null;
      sender_id: string | null;
      purpose: Purpose;
    }>(
      "select status, provider_id, provider_status, to_address, person_id, sender_id, purpose from spiral.messages where id = $1 and channel = 'sms' and direction = 'out' for update",
      [r.messageId],
    );
    if (!m || (m.provider_id && m.provider_id !== r.sid)) return;
    if (m.status === "sending") {
      // Our own record of the send isn't written yet: keep Twilio's furthest word for record() to
      // apply ("undelivered" then a late "sent" stays undelivered).
      if (furthestReport(m.provider_status, r.status) !== r.status) {
        await tx.query("update spiral.messages set provider_id = coalesce(provider_id, $2), updated_at = now() where id = $1", [r.messageId, r.sid]);
        return;
      }
      await tx.query(
        `update spiral.messages set provider_id = coalesce(provider_id, $2), provider_status = $3,
                error_code = coalesce($4, error_code), error = case when $4::text is not null then $5 else error end, updated_at = now()
          where id = $1`,
        [r.messageId, r.sid, r.status, r.errorCode, r.errorLabel ?? "The carrier didn't deliver it."],
      );
      return;
    }
    const next: MessageStatus | null =
      r.status === "delivered" ? "delivered" : r.status === "undelivered" || r.status === "failed" ? "failed" : ["queued", "sending", "sent", "accepted"].includes(r.status) ? "sent" : null;
    const forward = Boolean(next && (RANK[next] ?? 0) > (RANK[m.status] ?? 0) && m.status !== "failed" && m.status !== "delivered");
    // Every parameter is used whatever the case (Postgres must be able to type each one).
    await tx.query(
      `update spiral.messages set provider = 'twilio', provider_id = coalesce(provider_id, $2), provider_status = $3, updated_at = now(),
              status       = case when $4 then $5 else status end,
              sent_at      = case when $4 then coalesce(sent_at, now()) else sent_at end,
              delivered_at = case when $4 and $5 = 'delivered' then now() else delivered_at end,
              error_code   = case when $4 and $5 = 'failed' then $6 else error_code end,
              error        = case when $4 and $5 = 'failed' then $7 else error end
        where id = $1`,
      [r.messageId, r.sid, r.status, forward, next ?? m.status, r.errorCode, r.errorLabel ?? "The carrier didn't deliver it."],
    );
    if (forward && next === "failed" && r.errorCode === "21610") {
      await suppress(tx, { channel: "sms", address: m.to_address, reason: "stop", detail: "Twilio error 21610", personId: m.person_id });
    }
    // An unconfirmed text that Twilio now reports on did go out: it counts like any sent text.
    if (forward && m.status === "unknown" && next !== "failed") await countAsContact(tx, { ...m, channel: "sms" });
  });
}
