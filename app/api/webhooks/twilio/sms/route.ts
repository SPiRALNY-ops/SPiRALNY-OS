import { getDb } from "@/lib/db";
import { receiveSms } from "@/lib/messaging/inbound";
import { appUrl, twilioConfig } from "@/lib/messaging/server";
import { mediaFrom, readTwilioWebhook, twimlResponse } from "@/lib/messaging/webhooks";

/**
 * Twilio calls this for every text to Spiral NY's numbers (the Messaging Service's incoming
 * webhook). Signed by Twilio; stored before answering, so nothing depends on work after the
 * response. Answers with empty TwiML: Spiral OS never auto-replies (Twilio itself answers
 * STOP, START and HELP).
 */
export async function POST(request: Request) {
  const hook = await readTwilioWebhook(request, twilioConfig(), appUrl());
  if (!hook.ok) return hook.response;
  const p = hook.params;
  const sid = p.get("MessageSid");
  const from = p.get("From");
  if (!sid || !from) return Response.json({ error: "Missing MessageSid or From." }, { status: 400 });
  await receiveSms(
    await getDb(),
    { sid, from, to: p.get("To") ?? "", body: p.get("Body") ?? "", media: mediaFrom(p), optOutType: p.get("OptOutType") ?? null },
    { appUrl: appUrl() },
  );
  return twimlResponse();
}
