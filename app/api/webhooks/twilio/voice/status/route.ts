import { readVoiceHook } from "@/lib/calls/hooks";
import { outboundStatus } from "@/lib/calls/store";
import { getDb } from "@/lib/db";

/** The first leg of a call to a lead (the team member's own cell) changed: ringing, answered, ended. */
export async function POST(request: Request) {
  const hook = await readVoiceHook(request);
  if (!hook.ok) return hook.response;
  await outboundStatus(await getDb(), hook.messageId!, { status: hook.params.get("CallStatus") ?? null });
  return new Response(null, { status: 204 });
}
