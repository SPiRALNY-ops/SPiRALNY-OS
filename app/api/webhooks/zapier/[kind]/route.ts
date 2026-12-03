import { applyZapierContact, readZapierContact, secretMatches } from "@/lib/cutover/zapier";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { readForm, readJson } from "@/lib/request-body";

const ZAPIER_MAX_BODY = 256 * 1024;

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
  // One contact is a few KB; anything far larger isn't one.
  const read = (request.headers.get("content-type") ?? "").includes("json")
    ? await readJson(request, ZAPIER_MAX_BODY).then((r) => (typeof r === "string" ? r : r.value))
    : await readForm(request, ZAPIER_MAX_BODY).then((r) => (typeof r === "string" ? r : Object.fromEntries(r.entries())));
  if (read === "too-large") return Response.json({ error: "Too large." }, { status: 413 });
  if (!read || typeof read !== "object" || Array.isArray(read)) return Response.json({ error: "Send JSON or form fields." }, { status: 400 });
  const raw = read as Record<string, unknown>;
  const contact = readZapierContact(raw);
  if ("error" in contact) return Response.json({ error: contact.error }, { status: 422 });
  const r = await applyZapierContact(await getDb(), contact);
  if ("error" in r) return Response.json({ error: r.error }, { status: 422 });
  return Response.json({ ok: true, ...r });
}
