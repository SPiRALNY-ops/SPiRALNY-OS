import { getSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { archiveCsv } from "@/lib/highlevel/archive";

/**
 * Every HighLevel contact as last read, as a spreadsheet (CSV): the archive Spiral NY keeps after
 * cancelling HighLevel. Marcel's and OpsLabs' only. Never holds a password (none is ever stored).
 */
export async function GET() {
  const session = await getSession();
  if (session.status !== "signed-in") return Response.json({ error: "Sign in to see this." }, { status: 401 });
  if (session.user.role !== "owner" && session.user.role !== "opslabs") return Response.json({ error: "Only Marcel or OpsLabs can download this." }, { status: 403 });
  const db = await getDb();
  const day = new Date().toISOString().slice(0, 10);
  return new Response(archiveCsv(db), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="highlevel-contacts-${day}.csv"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
