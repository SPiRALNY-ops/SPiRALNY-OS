import { applyZapierContact, readZapierContact, secretMatches } from "@/lib/cutover/zapier";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";

/**
 * Spiral NY's Zaps (Webhooks by Zapier, POST, JSON or form fields) after the cutover: the same
 * "add or update a contact" HighLevel did. Checked by the shared secret (ZAPIER_SECRET, sent as the
 * x-spiral-secret header). Only "contact" exists. A retry does nothing twice: tags and notes are kept once.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/webhooks/zapier/[kind]">) {
  const { kind } = await ctx.params;
  if (kind !== "contact") return Response.json({ error: "Only /api/webhooks/zapier/contact exists." }, { status: 404 });
  if (!env().ZAPIER_SECRET) return Response.json({ error: "Zapier isn't set up on this server." }, { status: 503 });
  if (!secretMatches(request.headers, env().ZAPIER_SECRET)) return Response.json({ error: "Wrong or missing secret." }, { status: 401 });
  let raw: Record<string, unknown>;
  try {
    raw = (request.headers.get("content-type") ?? "").includes("json") ? ((await request.json()) as Record<string, unknown>) : Object.fromEntries((await request.formData()).entries());
  } catch {
    return Response.json({ error: "Send JSON or form fields." }, { status: 400 });
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return Response.json({ error: "Send JSON or form fields." }, { status: 400 });
  const contact = readZapierContact(raw);
  if ("error" in contact) return Response.json({ error: contact.error }, { status: 422 });
  const r = await applyZapierContact(await getDb(), contact);
  if ("error" in r) return Response.json({ error: r.error }, { status: 422 });
  return Response.json({ ok: true, ...r });
}
