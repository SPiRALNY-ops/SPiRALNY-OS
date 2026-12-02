import { readVoiceHook } from "@/lib/calls/hooks";
import { voiceUrl } from "@/lib/calls/server";
import { dialEnded } from "@/lib/calls/store";
import { hangup, record, say, twiml, twimlResponseOf } from "@/lib/calls/twiml";
import { getDb } from "@/lib/db";
import { readSettings } from "@/lib/messaging/settings";

/** The <Dial> ended (its action URL): how it went, and for a missed call in, the voicemail. */
export async function POST(request: Request) {
  const hook = await readVoiceHook(request);
  if (!hook.ok) return hook.response;
  const db = await getDb();
  const next = await dialEnded(db, hook.messageId!, {
    status: hook.params.get("DialCallStatus") ?? null,
    duration: hook.params.get("DialCallDuration") ?? null,
    bridged: hook.params.get("DialBridged") ?? null,
  });
  if (next === "done") return twimlResponseOf(twiml(hangup()));
  const { calls } = await readSettings(db);
  const m = { m: hook.messageId! };
  return twimlResponseOf(
    twiml(say(calls.voicemailGreeting) + record({ action: voiceUrl("/voicemail", m), recordingStatusCallback: voiceUrl("/recording", { ...m, kind: "voicemail" }) })),
  );
}
