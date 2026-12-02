import { readVoiceHook } from "@/lib/calls/hooks";
import { voiceUrl } from "@/lib/calls/server";
import { startInboundCall, withheld } from "@/lib/calls/store";
import { dial, record, say, twiml, twimlResponseOf } from "@/lib/calls/twiml";
import { getDb } from "@/lib/db";
import { toE164 } from "@/lib/phone";

/**
 * A call to Spiral NY's number (the number's "A call comes in" webhook). Signed by Twilio. The
 * caller hears the recording notice, then the team's cells ring at once, each screened (/screen:
 * press 1 to take it); nobody taking it goes to the voicemail (the Dial action, /after). With nobody
 * to ring, it's voicemail straight away.
 */
export async function POST(request: Request) {
  const hook = await readVoiceHook(request, false);
  if (!hook.ok) return hook.response;
  const p = hook.params;
  const callSid = p.get("CallSid");
  if (!callSid) return Response.json({ error: "Missing CallSid." }, { status: 400 });
  const call = await startInboundCall(await getDb(), { callSid, from: p.get("From") ?? "", to: p.get("To") ?? "" });
  const m = { m: call.messageId };
  if (!call.ringTo.length) {
    return twimlResponseOf(
      twiml(say(call.settings.voicemailGreeting) + record({ action: voiceUrl("/voicemail", m), recordingStatusCallback: voiceUrl("/recording", { ...m, kind: "voicemail" }) })),
    );
  }
  return twimlResponseOf(
    twiml(
      say(call.settings.recordingNotice) +
        dial({
          // Each phone is screened (press 1), so a phone's own voicemail never takes the call.
          numbers: call.ringTo.map((to) => ({ to, url: voiceUrl("/screen", m) })),
          ringFor: call.settings.ringSeconds,
          // A withheld caller ID can't be passed on (Twilio error 13214): the team sees Spiral NY's number instead.
          callerId: withheld(p.get("From") ?? "") ? (toE164(p.get("To")) ?? undefined) : undefined,
          action: voiceUrl("/after", m),
          recordingStatusCallback: voiceUrl("/recording", { ...m, kind: "call" }),
        }),
    ),
  );
}
