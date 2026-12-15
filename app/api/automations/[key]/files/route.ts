import { getSession, isManager } from "@/lib/auth/session";
import { MAX_FILE_BYTES, sizeWords } from "@/lib/automations/attachments";
import { uploadAutomationFile } from "@/lib/automations/files";
import { getDb } from "@/lib/db";
import { readForm } from "@/lib/request-body";
import { storageFromEnv } from "@/lib/storage";

const KEY = /^[a-z][a-z0-9_]{1,59}$/;
const SLOT = /^[a-z][a-z0-9_]{0,39}$/;

/** Only from a page of this site: a form on another site can't post here with the team's cookies. */
function sameSite(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * Uploads a PDF one of an automation's emails carries (multipart: `slot`, the file's key in the
 * definition, and `file`). Marcel and OpsLabs only: a file goes out with every email that carries
 * it from now on, as a publish would.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/automations/[key]/files">) {
  const session = await getSession();
  if (session.status !== "signed-in") return Response.json({ error: "Sign in again to upload." }, { status: 401 });
  if (!isManager(session.user)) return Response.json({ error: "Only Marcel or OpsLabs can add files to automations." }, { status: 403 });
  if (!sameSite(request)) return Response.json({ error: "Upload it from Spiral OS itself." }, { status: 403 });
  const { key } = await ctx.params;
  if (!KEY.test(key)) return Response.json({ error: "That automation doesn't exist." }, { status: 404 });
  const form = await readForm(request, MAX_FILE_BYTES + 64 * 1024);
  if (form === "too-large") return Response.json({ error: `That file is over ${sizeWords(MAX_FILE_BYTES)}; a file can be at most ${sizeWords(MAX_FILE_BYTES)}.` }, { status: 413 });
  if (form === "unreadable") return Response.json({ error: "That upload couldn't be read. Try again." }, { status: 400 });
  const slot = form.get("slot");
  const file = form.get("file");
  if (typeof slot !== "string" || !SLOT.test(slot)) return Response.json({ error: "Which file is this for?" }, { status: 400 });
  if (!(file instanceof File)) return Response.json({ error: "Choose a PDF to upload." }, { status: 400 });
  const storage = storageFromEnv();
  if (!storage) return Response.json({ error: "Files can't be kept on this server yet (storage isn't set up)." }, { status: 501 });
  const r = await uploadAutomationFile(await getDb(), storage, {
    automationKey: key,
    slot,
    filename: file.name,
    bytes: new Uint8Array(await file.arrayBuffer()),
    actorId: session.user.id,
  });
  if (!r.ok) return Response.json({ error: r.error }, { status: r.status });
  return Response.json({ file: r.file });
}
