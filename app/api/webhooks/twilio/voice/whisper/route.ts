import { readVoiceHook } from "@/lib/calls/hooks";
import { say, twiml, twimlResponseOf } from "@/lib/calls/twiml";
import { getDb } from "@/lib/db";
import { readSettings } from "@/lib/messaging/settings";

/** What the lead hears when they pick up, before they're connected (the <Number url>): the notice. */
export async function POST(request: Request) {
  const hook = await readVoiceHook(request);
  if (!hook.ok) return hook.response;
  const { calls } = await readSettings(await getDb());
  return twimlResponseOf(twiml(say(calls.outboundNotice)));
}
