/**
 * What every voice webhook does first: Twilio's signature (against APP_URL + path + query, like the
 * texting webhooks), the account, and the message the call belongs to (?m=, a uuid we put there).
 */
import "server-only";
import { readTwilioWebhook } from "@/lib/messaging/webhooks";
import { appUrl } from "@/lib/messaging/server";
import { voiceConfig, type VoiceConfig } from "./server";

export type VoiceHook = { ok: true; params: Map<string, string>; messageId: string | null; voice: VoiceConfig; search: URLSearchParams } | { ok: false; response: Response };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function readVoiceHook(request: Request, needsMessage = true): Promise<VoiceHook> {
  const voice = voiceConfig();
  const hook = await readTwilioWebhook(request, voice, appUrl());
  if (!hook.ok) return hook;
  const m = hook.search.get("m");
  if (needsMessage && !(m && UUID.test(m))) return { ok: false, response: Response.json({ error: "Missing the call's id." }, { status: 400 }) };
  return { ok: true, params: hook.params, messageId: m && UUID.test(m) ? m : null, voice: voice!, search: hook.search };
}
