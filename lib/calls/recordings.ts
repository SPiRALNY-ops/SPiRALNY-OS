/**
 * Recordings and voicemails, from Twilio to Spiral OS: each queued recording is downloaded, kept in
 * Spiral OS's storage as an attachment of its call (it plays in place on the lead), and only then
 * deleted from Twilio. A download that fails (or isn't there yet: Twilio can say a recording is ready a
 * moment before it serves it) is tried again (1, 5, 15, 60 minutes), then marked failed; deleting
 * Twilio's copy is retried on its own until it works.
 */
import { randomUUID } from "node:crypto";
import type { Db } from "@/lib/db/types";
import type { Fetch } from "@/lib/sources/http";
import { deleteRecording, recordingAudio, type VoiceAuth } from "@/lib/sources/twilio-voice";
import { fileKey, type Storage } from "@/lib/storage";

const BACKOFF_MIN = [1, 5, 15, 60];

export type RecordingDeps = { db: Db; storage: Storage | null; fetch: Fetch; voice: VoiceAuth | null; now?: () => Date };
export type RecordingResult = { stored: number; deleted: number; failed: number };

export async function storeRecordings(deps: RecordingDeps, limit = 5): Promise<RecordingResult> {
  const out: RecordingResult = { stored: 0, deleted: 0, failed: 0 };
  if (!deps.voice || !deps.storage) return out;
  const now = (deps.now ?? (() => new Date()))();
  const due = await deps.db.query<{ recording_sid: string; message_id: string; kind: "call" | "voicemail"; status: string; attempts: number }>(
    `select recording_sid, message_id, kind, status, attempts from spiral.call_recordings
      where next_try_at <= $1 and (status = 'queued' or (status = 'stored' and not twilio_deleted)) order by created_at limit $2`,
    [now.toISOString(), limit],
  );
  for (const r of due) {
    try {
      if (r.status === "queued") {
        const bytes = await recordingAudio(deps.fetch, deps.voice, r.recording_sid);
        // Twilio may not serve it the moment it says it's ready: a 404 is tried again (Help Center 44750147594523).
        if (!bytes) throw new Error("Twilio doesn't have the recording (yet).");
        const id = randomUUID();
        await deps.storage.put(fileKey(id), bytes, "audio/mpeg");
        await deps.db.transaction(async (tx) => {
          const [a] = await tx.query<{ id: string }>(
            `insert into spiral.message_attachments (id, message_id, filename, content_type, size_bytes, storage_path) values ($1, $2, $3, 'audio/mpeg', $4, $5) returning id`,
            [id, r.message_id, r.kind === "voicemail" ? "Voicemail.mp3" : "Call recording.mp3", bytes.length, fileKey(id)],
          );
          await tx.query("update spiral.call_recordings set status = 'stored', attachment_id = $2, last_error = null, updated_at = now() where recording_sid = $1", [r.recording_sid, a.id]);
        });
        out.stored++;
      }
      await deleteRecording(deps.fetch, deps.voice, r.recording_sid);
      await deps.db.query("update spiral.call_recordings set twilio_deleted = true, updated_at = now() where recording_sid = $1", [r.recording_sid]);
      out.deleted++;
    } catch (error) {
      const attempts = r.attempts + 1;
      const giveUp = r.status === "queued" && attempts > BACKOFF_MIN.length;
      await deps.db.query(
        `update spiral.call_recordings set attempts = $2, last_error = $3, status = case when $4 then 'failed' else status end, next_try_at = $5, updated_at = now() where recording_sid = $1`,
        [r.recording_sid, attempts, (error as Error).message.slice(0, 300), giveUp, new Date(now.getTime() + BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)] * 60_000).toISOString()],
      );
      out.failed++;
    }
  }
  return out;
}
