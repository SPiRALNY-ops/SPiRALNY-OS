import { readVoiceHook } from "@/lib/calls/hooks";
import { voiceUrl } from "@/lib/calls/server";
import { gather, hangup, say, twiml, twimlResponseOf } from "@/lib/calls/twiml";
import { getDb } from "@/lib/db";

/**
 * Calling a lead: Twilio rang the team member's own cell and it answered. First they press 1 (so if
 * their phone's voicemail answered, the lead is never called into it), then /bridge-go connects them.
 */
export async function POST(request: Request) {
  const hook = await readVoiceHook(request);
  if (!hook.ok) return hook.response;
  const [c] = await (await getDb()).query<{ full_name: string | null }>(
    "select p.full_name from spiral.messages m left join spiral.people p on p.id = m.person_id where m.id = $1 and m.channel = 'call' and m.direction = 'out'",
    [hook.messageId],
  );
  if (!c) return twimlResponseOf(twiml(say("Sorry, this call can't be connected.") + hangup()));
  return twimlResponseOf(
    twiml(
      gather({ action: voiceUrl("/bridge-go", { m: hook.messageId! }), prompt: `Spiral N Y. Press 1 to call ${c.full_name ?? "the lead"}.` }) +
        say("No key was pressed, so the call wasn't placed. Goodbye.") +
        hangup(),
    ),
  );
}
