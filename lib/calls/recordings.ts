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
const CLAIM_MS = 10 * 60_000;

export type RecordingDeps = { db: Db; storage: Storage | null; fetch: Fetch; voice: VoiceAuth | null; now?: () => Date };
export type RecordingResult = { stored: number; deleted: number; failed: number };

export async function storeRecordings(deps: RecordingDeps, limit = 5): Promise<RecordingResult> {
  const out: RecordingResult = { stored: 0, deleted: 0, failed: 0 };
  if (!deps.voice || !deps.storage) return out;
  const now = (deps.now ?? (() => new Date()))();
  // Claimed (pushed 10 minutes ahead) in one statement, so the webhook's own try and the minute's
  // tick never keep the same recording twice; a server that stops mid-way leaves it for later. Due by
  // the database's clock too: a recording queued this very millisecond is due (JS has no microseconds).
  const due = await deps.db.query<{ recording_sid: string; message_id: string; kind: "call" | "voicemail"; status: string; attempts: number }>(
    `with due as (
       select recording_sid from spiral.call_recordings
        where next_try_at <= greatest($1::timestamptz, now()) and (status = 'queued' or (status = 'stored' and not twilio_deleted)) order by created_at limit $2 for update skip locked)
     update spiral.call_recordings r set next_try_at = $3 from due where r.recording_sid = due.recording_sid
     returning r.recording_sid, r.message_id, r.kind, r.status, r.attempts`,
    [now.toISOString(), limit, new Date(now.getTime() + CLAIM_MS).toISOString()],
  );
  for (const r of due) {
    // Kept in this pass: a later failure (deleting Twilio's copy) is only about the delete.
    let kept = r.status === "stored";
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
        kept = true;
        out.stored++;
      }
      await deleteRecording(deps.fetch, deps.voice, r.recording_sid);
      await deps.db.query("update spiral.call_recordings set twilio_deleted = true, updated_at = now() where recording_sid = $1", [r.recording_sid]);
      out.deleted++;
    } catch (error) {
      const attempts = r.attempts + 1;
      // Only a download that keeps failing gives up; a recording already kept never becomes "failed"
      // (deleting Twilio's copy is simply tried again later).
      const giveUp = !kept && attempts > BACKOFF_MIN.length;
      await deps.db.query(
        `update spiral.call_recordings set attempts = $2, last_error = $3, status = case when $4 and status = 'queued' then 'failed' else status end, next_try_at = $5, updated_at = now() where recording_sid = $1`,
        [r.recording_sid, attempts, (error as Error).message.slice(0, 300), giveUp, new Date(now.getTime() + BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)] * 60_000).toISOString()],
      );
      out.failed++;
    }
  }
  return out;
}
