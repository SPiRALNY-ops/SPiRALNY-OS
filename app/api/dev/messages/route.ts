import { getDb } from "@/lib/db";
import { receiveSms } from "@/lib/messaging/inbound";
import { snippetOf } from "@/lib/messaging/render";
import { appUrl, messagesTick } from "@/lib/messaging/server";
import { parseKey } from "@/lib/crypto";
import { env } from "@/lib/env";
import { unsubscribeToken, unsubscribeUrls } from "@/lib/messaging/unsubscribe";

/**
 * Local development only (404 anywhere else): pretend a lead wrote in, to see unread replies on Leads and the
 * conversation without Twilio or Gmail, or run the sending tick now instead of waiting for it.
 *   POST {"kind":"sms","from":"+19175550134","body":"Hi"}
 *   POST {"kind":"email","personId":"…","subject":"Re: Hi","body":"Hello"}
 *   POST {"kind":"tick"}
 *   POST {"kind":"unsubscribe-link"}   (the unsubscribe page for the latest email sent)
 */
export async function POST(request: Request) {
  if (process.env.NODE_ENV !== "development") return new Response("Not found", { status: 404 });
  const input = (await request.json().catch(() => ({}))) as Record<string, string>;
  const db = await getDb();
  if (input.kind === "tick") return Response.json(await messagesTick());
  if (input.kind === "unsubscribe-link") {
    const [m] = await db.query<{ id: string }>("select id from spiral.messages where channel = 'email' and direction = 'out' order by created_at desc limit 1");
    if (!m) return Response.json({ error: "No email has been written yet." }, { status: 404 });
    return Response.json(unsubscribeUrls(appUrl() ?? "http://localhost:3000", unsubscribeToken(m.id, parseKey(env().APP_ENCRYPTION_KEY))));
  }
  if (input.kind === "sms") {
    const r = await receiveSms(
      db,
      { sid: `SMdev${Date.now()}${Math.random().toString(36).slice(2, 6)}`, from: input.from, to: "+16465510590", body: input.body ?? "", media: [], optOutType: input.optOutType ?? null },
      { appUrl: "http://localhost:3000" },
    );
    return Response.json(r);
  }
  if (input.kind === "email") {
    const [p] = await db.query<{ email: string | null; full_name: string | null }>("select email, full_name from spiral.people where id = $1", [input.personId]);
    if (!p?.email) return Response.json({ error: "That lead has no email." }, { status: 400 });
    const [m] = await db.query<{ id: string }>(
      `insert into spiral.messages (person_id, channel, direction, status, from_address, from_name, to_address, subject, body_text, snippet, thread_key, rfc_message_id, provider, provider_id, sent_at)
       values ($1, 'email', 'in', 'received', $2, $3, 'info@spiralny.com', $4, $5, $6, $7, $8, 'gmail', $9, now()) returning id`,
      [input.personId, p.email, p.full_name, input.subject ?? "(no subject)", input.body ?? "", snippetOf(input.body ?? ""), `dev-thread-${input.personId}`, `<dev${Date.now()}@example.com>`, `dev${Date.now()}`],
    );
    return Response.json({ status: "stored", messageId: m.id });
  }
  return Response.json({ error: "kind must be sms, email or tick." }, { status: 400 });
}
