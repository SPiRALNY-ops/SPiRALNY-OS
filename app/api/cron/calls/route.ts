import { storeRecordings } from "@/lib/calls/recordings";
import { voiceConfig } from "@/lib/calls/server";
import { settleCalls } from "@/lib/calls/store";
import { getDb } from "@/lib/db";
import { appUrl } from "@/lib/messaging/server";
import { storageFromEnv } from "@/lib/storage";
import { cronAuthError } from "@/lib/sync/cron-auth";

/** Every minute: recordings still to keep (or to delete from Twilio), and calls Twilio never finished telling us about. */
export async function POST(request: Request) {
  const denied = cronAuthError(request);
  if (denied) return denied;
  try {
    const db = await getDb();
    const voice = voiceConfig();
    const settled = await settleCalls(db, { appUrl: appUrl() });
    const recordings = await storeRecordings({ db, storage: storageFromEnv(), fetch, voice });
    return Response.json({ settled, recordings });
  } catch (error) {
    console.error("[calls] tick failed", error instanceof Error ? error.message : error);
    return Response.json({ error: "The calls tick failed; it runs again in a minute." }, { status: 500 });
  }
}
