import { getDb } from "@/lib/db";
import { applySmsStatus } from "@/lib/messaging/outbox";
import { appUrl, twilioConfig } from "@/lib/messaging/server";
import { readTwilioWebhook, twimlResponse } from "@/lib/messaging/webhooks";
import { SMS_ERROR_LABELS } from "@/lib/sources/twilio";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Twilio's delivery reports for texts Spiral OS sent. The StatusCallback URL carries our message
 * id (?m=); reports can arrive out of order, so the status only moves forward (applySmsStatus).
 */
export async function POST(request: Request) {
  const hook = await readTwilioWebhook(request, twilioConfig(), appUrl());
  if (!hook.ok) return hook.response;
  const messageId = hook.search.get("m");
  const sid = hook.params.get("MessageSid");
  const status = hook.params.get("MessageStatus");
  if (!messageId || !UUID.test(messageId) || !sid || !status) return Response.json({ error: "Missing fields." }, { status: 400 });
  const errorCode = hook.params.get("ErrorCode") || null;
  await applySmsStatus(await getDb(), {
    messageId,
    sid,
    status,
    errorCode,
    errorLabel: errorCode ? (SMS_ERROR_LABELS[errorCode] ?? `The carrier didn't deliver it (Twilio error ${errorCode}).`) : null,
  });
  return twimlResponse();
}
