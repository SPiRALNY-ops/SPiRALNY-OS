import { readVoiceHook } from "@/lib/calls/hooks";
import { hangup, say, twiml, twimlResponseOf } from "@/lib/calls/twiml";

/** The team member pressed a key on the screen: 1 connects them (the screen ends), anything else hangs up their phone. */
export async function POST(request: Request) {
  const hook = await readVoiceHook(request);
  if (!hook.ok) return hook.response;
  return twimlResponseOf(twiml(hook.params.get("Digits") === "1" ? say("Connecting.") : hangup()));
}
