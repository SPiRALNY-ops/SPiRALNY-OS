import { readVoiceHook } from "@/lib/calls/hooks";
import { voicemailEnded } from "@/lib/calls/store";
import { hangup, say, twiml, twimlResponseOf } from "@/lib/calls/twiml";
import { getDb } from "@/lib/db";
import { appUrl } from "@/lib/messaging/server";

/** The voicemail ended (the <Record> action URL): what they left, and the team's text. */
export async function POST(request: Request) {
  const hook = await readVoiceHook(request);
  if (!hook.ok) return hook.response;
  await voicemailEnded(await getDb(), hook.messageId!, { duration: hook.params.get("RecordingDuration") ?? null, appUrl: appUrl() });
  return twimlResponseOf(twiml(say("Thank you. Goodbye.") + hangup()));
}
