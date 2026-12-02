/** Calls on this server: Twilio's voice settings from the environment, and the webhook addresses. */
import "server-only";
import { env } from "@/lib/env";
import { appUrl } from "@/lib/messaging/server";
import { toE164 } from "@/lib/phone";

export type VoiceConfig = { accountSid: string; apiKeySid: string; apiKeySecret: string; authToken: string; number: string };

/** Everything calls need, or null (then Call opens the phone's own app, and the webhooks refuse). */
export function voiceConfig(): VoiceConfig | null {
  const e = env();
  const number = toE164(e.TWILIO_VOICE_NUMBER);
  if (!e.TWILIO_ACCOUNT_SID || !e.TWILIO_API_KEY_SID || !e.TWILIO_API_KEY_SECRET || !e.TWILIO_AUTH_TOKEN || !number || !appUrl()) return null;
  return { accountSid: e.TWILIO_ACCOUNT_SID, apiKeySid: e.TWILIO_API_KEY_SID, apiKeySecret: e.TWILIO_API_KEY_SECRET, authToken: e.TWILIO_AUTH_TOKEN, number };
}

/** "https://os.spiralny.com/api/webhooks/twilio/voice/after?m=…" */
export function voiceUrl(path: string, query: Record<string, string> = {}): string {
  const q = new URLSearchParams(query).toString();
  return `${appUrl()}/api/webhooks/twilio/voice${path}${q ? `?${q}` : ""}`;
}
