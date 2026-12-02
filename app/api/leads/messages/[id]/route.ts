import { getSession, canSee } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { fullEmail } from "@/lib/leads/message-files";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The full HTML of one email, for "Show the full email" (shown in a sandboxed frame). */
export async function GET(_request: Request, ctx: RouteContext<"/api/leads/messages/[id]">) {
  const session = await getSession();
  if (session.status !== "signed-in" || !canSee(session.user, "leads")) return Response.json({ error: "Sign in to see this." }, { status: 401 });
  const { id } = await ctx.params;
  if (!UUID.test(id)) return Response.json({ error: "Not found." }, { status: 404 });
  const email = await fullEmail(await getDb(), id);
  if (!email) return Response.json({ error: "Not found." }, { status: 404 });
  return Response.json(email, { headers: { "cache-control": "private, no-store" } });
}
