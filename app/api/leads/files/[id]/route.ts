import { canSee, getSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { downloadHeaders } from "@/lib/leads/message-files";
import { storageFromEnv } from "@/lib/storage";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A file kept on a lead (a professional photo from HighLevel's Welcome form). Pictures can be
 * shown in place with ?view=1 (a thumbnail); anything else always downloads, sandboxed.
 */
export async function GET(request: Request, ctx: RouteContext<"/api/leads/files/[id]">) {
  const session = await getSession();
  if (session.status !== "signed-in" || !canSee(session.user, "leads")) return Response.json({ error: "Sign in to see this." }, { status: 401 });
  const { id } = await ctx.params;
  if (!UUID.test(id)) return Response.json({ error: "Not found." }, { status: 404 });
  const [file] = await (await getDb()).query<{ storage_path: string; filename: string; content_type: string }>(
    "select storage_path, filename, content_type from spiral.files where id = $1",
    [id],
  );
  if (!file) return Response.json({ error: "Not found." }, { status: 404 });
  const storage = storageFromEnv();
  if (!storage) return Response.json({ error: "Stored files aren't readable on this server yet." }, { status: 501 });
  const bytes = await storage.get(file.storage_path);
  if (!bytes) return Response.json({ error: "That file is missing." }, { status: 404 });
  const inline = new URL(request.url).searchParams.get("view") === "1";
  return new Response(bytes, { headers: downloadHeaders(file.filename, file.content_type, { inline }) });
}
