import { readVoiceHook } from "@/lib/calls/hooks";
import { voiceUrl } from "@/lib/calls/server";
import { dial, hangup, say, twiml, twimlResponseOf } from "@/lib/calls/twiml";
import { getDb } from "@/lib/db";

/**
 * The team member pressed 1: Twilio calls the lead from Spiral NY's number. The lead hears the notice
 * when they pick up (/whisper), then they're connected. Recorded from the answer, both sides.
 */
export async function POST(request: Request) {
  const hook = await readVoiceHook(request);
  if (!hook.ok) return hook.response;
  if (hook.params.get("Digits") !== "1") return twimlResponseOf(twiml(say("The call wasn't placed. Goodbye.") + hangup()));
  const [c] = await (await getDb()).query<{ to_address: string; full_name: string | null }>(
    "select m.to_address, p.full_name from spiral.messages m left join spiral.people p on p.id = m.person_id where m.id = $1 and m.channel = 'call' and m.direction = 'out'",
    [hook.messageId],
  );
  if (!c) return twimlResponseOf(twiml(say("Sorry, this call can't be connected.") + hangup()));
  const m = { m: hook.messageId! };
  return twimlResponseOf(
    twiml(
      say(`Calling ${c.full_name ?? "them"} now.`) +
        dial({
          numbers: [{ to: c.to_address, url: voiceUrl("/whisper", m) }],
          callerId: hook.voice.number,
          ringFor: 30,
          action: voiceUrl("/after", m),
          recordingStatusCallback: voiceUrl("/recording", { ...m, kind: "call" }),
        }),
    ),
  );
}
