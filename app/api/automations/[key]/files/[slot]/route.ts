import { canSee, getSession } from "@/lib/auth/session";
import { automationFileFor } from "@/lib/automations/files";
import { getDb } from "@/lib/db";
import { downloadHeaders } from "@/lib/leads/message-files";
import { storageFromEnv } from "@/lib/storage";

const KEY = /^[a-z][a-z0-9_]{1,59}$/;
const SLOT = /^[a-z][a-z0-9_]{0,39}$/;

/** An automation's file as uploaded, to check it (always a download, in its own sandbox). */
export async function GET(_request: Request, ctx: RouteContext<"/api/automations/[key]/files/[slot]">) {
  const session = await getSession();
  if (session.status !== "signed-in" || !canSee(session.user, "settings")) return Response.json({ error: "Sign in to see this." }, { status: 401 });
  const { key, slot } = await ctx.params;
  if (!KEY.test(key) || !SLOT.test(slot)) return Response.json({ error: "Not found." }, { status: 404 });
  const file = await automationFileFor(await getDb(), key, slot);
  if (!file) return Response.json({ error: "Not found." }, { status: 404 });
  const storage = storageFromEnv();
  if (!storage) return Response.json({ error: "Stored files aren't readable on this server yet." }, { status: 501 });
  const bytes = await storage.get(file.storage_path);
  if (!bytes) return Response.json({ error: "That file is missing." }, { status: 404 });
  return new Response(bytes, { headers: downloadHeaders(file.filename, file.content_type) });
}
