import { readVoiceHook } from "@/lib/calls/hooks";
import { voiceUrl } from "@/lib/calls/server";
import { gather, hangup, twiml, twimlResponseOf } from "@/lib/calls/twiml";
import { getDb } from "@/lib/db";

/**
 * A team phone answered a call to Spiral NY (<Number url>). Who's calling, and press 1 to take it.
 * Nothing pressed (the phone's own voicemail answered) hangs up this phone, so the caller reaches
 * Spiral NY's voicemail instead (Twilio's way to keep a personal voicemail from taking the call).
 */
export async function POST(request: Request) {
  const hook = await readVoiceHook(request);
  if (!hook.ok) return hook.response;
  const [c] = await (await getDb()).query<{ full_name: string | null; from_address: string }>(
    "select p.full_name, m.from_address from spiral.messages m left join spiral.people p on p.id = m.person_id where m.id = $1",
    [hook.messageId],
  );
  const who = c?.full_name ?? (c && /^\+\d+$/.test(c.from_address) ? c.from_address.replace(/^\+1/, "").split("").join(" ") : "a caller");
  return twimlResponseOf(twiml(gather({ action: voiceUrl("/screen-ok", { m: hook.messageId! }), prompt: `Call to Spiral N Y from ${who}. Press 1 to take it.` }) + hangup()));
}
