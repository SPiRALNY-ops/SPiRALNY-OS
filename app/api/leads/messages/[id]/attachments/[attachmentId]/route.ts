import { getSession, canSee } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { attachmentSource, downloadHeaders, fileResponse } from "@/lib/leads/message-files";
import { mailbox, twilioConfig } from "@/lib/messaging/server";
import { storageFromEnv } from "@/lib/storage";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One attachment, read from where it lives (Gmail for incoming email, Twilio for texted pictures, or Spiral OS's own copy). */
export async function GET(request: Request, ctx: RouteContext<"/api/leads/messages/[id]/attachments/[attachmentId]">) {
  const session = await getSession();
  if (session.status !== "signed-in" || !canSee(session.user, "leads")) return Response.json({ error: "Sign in to see this." }, { status: 401 });
  const { id, attachmentId } = await ctx.params;
  if (!UUID.test(id) || !UUID.test(attachmentId)) return Response.json({ error: "Not found." }, { status: 404 });
  const source = await attachmentSource(await getDb(), id, attachmentId);
  if (!source) return Response.json({ error: "Not found." }, { status: 404 });

  if (source.kind === "gmail") {
    const box = mailbox();
    if (!box) return Response.json({ error: "Email isn't connected on this server." }, { status: 503 });
    const bytes = await box.attachment(source.gmailMessageId, source.attachmentId);
    return fileResponse(request, new Uint8Array(bytes), downloadHeaders(source.filename, source.contentType));
  }
  if (source.kind === "twilio") {
    const c = twilioConfig();
    if (!c) return Response.json({ error: "Texting isn't connected on this server." }, { status: 503 });
    const res = await fetch(source.url, {
      headers: { authorization: `Basic ${Buffer.from(`${c.apiKeySid}:${c.apiKeySecret}`).toString("base64")}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok || !res.body) return Response.json({ error: "Twilio didn't send the picture." }, { status: 502 });
    return new Response(res.body, { headers: downloadHeaders(source.filename, res.headers.get("content-type") ?? source.contentType) });
  }
  const storage = storageFromEnv();
  const bytes = storage ? await storage.get(source.path) : null;
  if (!bytes) return Response.json({ error: storage ? "That file is missing." : "Stored files aren't readable on this server yet." }, { status: storage ? 404 : 501 });
  // A recording or voicemail plays in Safari only when a byte range can be asked for.
  return fileResponse(request, bytes, downloadHeaders(source.filename, source.contentType));
}
