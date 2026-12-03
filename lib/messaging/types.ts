/**
 * Sending and conversations: shared names (server and browser).
 */

export type Channel = "email" | "sms";
export const CHANNELS: Channel[] = ["email", "sms"];
export const CHANNEL_LABELS: Record<Channel, string> = { email: "Email", sms: "Text" };

/**
 * How far sending may go, per channel:
 *  - outbox: nothing leaves Spiral OS (messages are kept, marked "held");
 *  - allowlist: only to the team's own addresses and the test list (for trying things out);
 *  - live: to anyone who hasn't opted out.
 */
export type SendMode = "outbox" | "allowlist" | "live";
export const SEND_MODES: SendMode[] = ["outbox", "allowlist", "live"];
export const MODE_RANK: Record<SendMode, number> = { outbox: 0, allowlist: 1, live: 2 };
export const lowerMode = (a: SendMode, b: SendMode): SendMode => (MODE_RANK[a] <= MODE_RANK[b] ? a : b);

export type MessageStatus = "queued" | "sending" | "sent" | "delivered" | "failed" | "unknown" | "held" | "canceled" | "received";
export type Direction = "out" | "in";

/**
 * Why a message is sent: a person writing to a lead, an automation, a newsletter, an alert to the
 * team, or a test. Automated and marketing email carries an unsubscribe link; a person's own email
 * reads like any email they'd write.
 */
export type Purpose = "conversation" | "automated" | "marketing" | "alert" | "test";

/**
 * Texts outside quiet hours (9 AM to 8 PM their time unless Settings says otherwise):
 * defer = wait for the morning, skip = don't send at all (a reminder that would be stale),
 * ignore = send now (someone on the team chose to).
 */
export type QuietPolicy = "defer" | "skip" | "ignore";

export type SuppressionReason = "stop" | "unsubscribed" | "bounced" | "complaint" | "by_hand" | "imported";
/**
 * Why an opt-out can't simply be lifted. STOP is Twilio's own list (only START undoes it). An
 * unsubscribe or a spam report was the person's own choice: lifted only once they've asked to hear
 * from Spiral NY again (`theyAsked`), which the screen asks first.
 */
export function liftProblem(reason: SuppressionReason, theyAsked = false): { error: string; code?: "they_asked" } | null {
  if (reason === "stop") return { error: "They replied STOP. Texts start again only when they text START to Spiral NY's number." };
  if ((reason === "unsubscribed" || reason === "complaint") && !theyAsked)
    return { code: "they_asked", error: `They ${SUPPRESSION_LABELS[reason]} themselves. Allow it again only if they've asked to hear from Spiral NY.` };
  return null;
}

/** The opt-out list in Settings shows this many people a page. */
export const OPT_OUTS_PAGE = 25;

export const SUPPRESSION_LABELS: Record<SuppressionReason, string> = {
  stop: "replied STOP",
  unsubscribed: "unsubscribed",
  bounced: "the email bounced",
  complaint: "marked it as spam",
  by_hand: "set by the team",
  imported: "opted out in HighLevel",
};
