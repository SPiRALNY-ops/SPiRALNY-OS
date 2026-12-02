"use server";

/**
 * Call a lead through Spiral NY's number: Twilio rings the caller's own cell first, then the lead.
 * Calls follow the texting switch (a test copy never rings a real lead); see lib/calls/store.ts.
 */
import { refresh } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { createOutboundCall, mayCall, outboundPlaced } from "@/lib/calls/store";
import { voiceConfig, voiceUrl } from "@/lib/calls/server";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { parse } from "@/lib/leads/action-kit";
import type { ActionResult } from "@/lib/leads/types";
import { ceilingFrom, effectiveModes, readSettings } from "@/lib/messaging/settings";
import { placeCall } from "@/lib/sources/twilio-voice";

const Input = z.object({ personId: z.uuid() });

export async function startCall(input: unknown): Promise<ActionResult<{ cell: string }>> {
  const user = await requireUser();
  const p = parse(Input, input);
  if (!p.ok) return p;
  const voice = voiceConfig();
  if (!voice) return { ok: false, error: "Calls through Spiral NY's number aren't connected yet." };
  const db = await getDb();
  const mode = effectiveModes(ceilingFrom(env()), await readSettings(db)).sms;
  const may = await mayCall(db, { personId: p.data.personId, userId: user.id, mode, envAllowlist: env().SENDING_ALLOWLIST });
  if (!may.ok) return may;
  const messageId = await createOutboundCall(db, { personId: p.data.personId, userId: user.id, to: may.to, from: voice.number });
  try {
    const call = await placeCall(fetch, voice, {
      to: may.cell,
      url: voiceUrl("/bridge", { m: messageId }),
      statusCallback: voiceUrl("/status", { m: messageId }),
    });
    await outboundPlaced(db, messageId, { sid: call.sid });
  } catch (error) {
    await outboundPlaced(db, messageId, { error: error instanceof Error ? error.message : String(error) });
    refresh();
    return { ok: false, error: "Twilio couldn't place the call. Try again, or use your phone's app." };
  }
  refresh();
  return { ok: true, cell: may.cell };
}
