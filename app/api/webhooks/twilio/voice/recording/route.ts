import { after } from "next/server";
import { readVoiceHook } from "@/lib/calls/hooks";
import { storeRecordings } from "@/lib/calls/recordings";
import { recordingReady } from "@/lib/calls/store";
import { getDb } from "@/lib/db";
import { storageFromEnv } from "@/lib/storage";

/** A call's recording or a voicemail is ready (recordingStatusCallback): queued, then kept and deleted from Twilio. */
export async function POST(request: Request) {
  const hook = await readVoiceHook(request);
  if (!hook.ok) return hook.response;
  const kind = hook.search.get("kind") === "voicemail" ? "voicemail" : "call";
  const db = await getDb();
  const queued = await recordingReady(db, {
    messageId: hook.messageId!,
    recordingSid: hook.params.get("RecordingSid") ?? "",
    kind,
    status: hook.params.get("RecordingStatus") ?? null,
    duration: hook.params.get("RecordingDuration") ?? null,
  });
  // Kept right away, after answering; the messages tick picks up anything that fails here.
  if (queued) after(() => storeRecordings({ db, storage: storageFromEnv(), fetch, voice: hook.voice }).catch((e) => console.error("[calls] recording", (e as Error).message)));
  return new Response(null, { status: 204 });
}
