import { getDb } from "@/lib/db";
import { checkAnswers, NO_CONTACT, PHOTO_MAX_BYTES, type FileInfo } from "@/lib/forms/answers";
import { allowTry, checkStamp, clientAddress, HONEYPOT, overLimit, readWelcomeToken } from "@/lib/forms/security";
import { ensureForms, formKey } from "@/lib/forms/server";
import { formBySlug, submitEntry, type Upload } from "@/lib/forms/store";
import { env } from "@/lib/env";
import { readForm } from "@/lib/request-body";
import { storageFromEnv } from "@/lib/storage";

/**
 * Where Spiral OS's public forms are sent (multipart form data from /f/<slug>). Public: anyone may
 * send one, so it checks everything itself, in this order: the form is taking answers, the sender's
 * rate (before the body is read), the size, the honeypot and the time trap (a bot is told "thank
 * you" and nothing is kept), the Welcome link (signed, unexpired, unused), then every answer. Answers never come back
 * in an error, and a password never leaves this request except as part of the entry's onboarding.
 */
/** The most a form may send: a photo's worth for each photo it asks for, and room for the words. */
const maxBody = (photos: number) => photos * PHOTO_MAX_BYTES + 2 * 1024 * 1024;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request, ctx: RouteContext<"/api/forms/[slug]">) {
  const { slug } = await ctx.params;
  const db = await getDb();
  await ensureForms(db);
  const form = await formBySlug(db, slug);
  if (!form) return json({ error: "There's no such form." }, 404);
  if (form.status !== "active") return json({ error: "This form isn't taking answers right now." }, 403);
  const key = formKey();
  if (!key) return json({ error: "This form isn't set up yet." }, 503);

  // (Under `next dev` every try comes from this computer, so checks and tests aren't rate-limited there.)
  const limited = process.env.NODE_ENV !== "development";
  const tooMany = () => json({ error: "That's a lot of tries. Wait a few minutes, then send it again." }, 429);
  // Every try counts, before a byte of it is read: a filled honeypot or an out-of-date page too, so
  // nobody can send 12 MB again and again by getting those wrong. A sender already over the limit
  // is turned away without being read or counted (a flood never fills the table either).
  if (limited) {
    const from = clientAddress(request.headers);
    if ((await overLimit(db, from, key)) || !(await allowTry(db, from, key))) return tooMany();
  }

  // Counted as it arrives, so a chunked upload (no Content-Length) can't run past the limit either.
  const photos = form.definition.fields.filter((f) => f.type === "photo").length;
  const data = await readForm(request, maxBody(photos));
  if (data === "too-large") return json({ error: photos ? "That's too large to send. Use a photo under 10 MB." : "That's too large to send." }, 413);
  if (data === "unreadable") return json({ error: "The form couldn't be read. Reload the page and try again." }, 400);

  // The hidden field people never see or fill: a bot. Thanked, and nothing kept.
  const honey = data.get(HONEYPOT);
  if (typeof honey === "string" && honey.trim()) return json({ ok: true });
  // The page's time. Never a silent "thanks" for these: a person whose browser filled the form in a
  // click can be quick, and a page from before a key change can't be read. They're asked to send
  // again (a person can; a bot posting blind doesn't), and nothing is kept until then.
  const stamp = checkStamp(String(data.get("_t") ?? ""), key);
  if (stamp === "fast") return json({ error: "That was quick! Check your answers, then press Send again." }, 425);
  if (stamp === "bad") return json({ error: "This page is out of date. Reload it and send the form again." }, 409);
  if (stamp === "stale") return json({ error: "This page was open for a long time. Reload it and send the form again." }, 409);

  let link: { personId: string; nonce: string } | undefined;
  if (form.kind === "welcome") {
    const read = readWelcomeToken(String(data.get("_l") ?? ""), slug, key);
    if (read === "expired") return json({ error: "This link has expired. Ask Spiral NY for a new one." }, 410);
    if (!read) return json({ error: "This form opens from the link Spiral NY emailed you. Use that link, or ask for a new one." }, 403);
    link = { personId: read.personId, nonce: read.nonce };
  }

  const input: Record<string, string | FileInfo | null> = {};
  const uploads: Upload[] = [];
  for (const f of form.definition.fields) {
    const v = data.get(f.key);
    if (f.type === "photo") {
      const file = v instanceof File && v.size > 0 ? v : null;
      input[f.key] = file ? { name: file.name, type: file.type, size: file.size } : null;
      if (file && file.size <= PHOTO_MAX_BYTES) uploads.push({ key: f.key, name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
    } else input[f.key] = typeof v === "string" ? v : null;
  }
  const checked = checkAnswers(form.definition, input, { needsContact: form.kind !== "welcome" });
  if (!checked.ok) return json({ errors: checked.errors }, 422);

  const page = data.get("_page");
  const result = await submitEntry(db, storageFromEnv(), {
    form,
    values: checked.values,
    uploads,
    link,
    pageUrl: typeof page === "string" && /^https?:\/\//.test(page) ? page : null,
    now: new Date(),
    onboarding: form.kind === "welcome" ? { key, domain: env().GOOGLE_WORKSPACE_DOMAIN } : undefined,
  });
  if (result.ok) return json({ ok: true });
  switch (result.reason) {
    case "used":
      return json({ error: "This link has already been used to send the form. If something needs changing, reply to Spiral NY's email." }, 409);
    case "unknown_person":
      return json({ error: "This link is no longer valid. Ask Spiral NY for a new one." }, 410);
    case "no_contact": {
      const f = form.definition.fields.find((x) => x.target === "email" || x.target === "phone");
      return f ? json({ errors: { [f.key]: NO_CONTACT } }, 422) : json({ error: NO_CONTACT }, 422);
    }
    case "bad_photo":
      return json({ errors: { [result.field!]: "That file isn't a picture we can read. Add a JPEG, PNG or WebP photo." } }, 422);
    case "no_storage":
      console.error("[forms] a photo came in but file storage isn't set up");
      return json({ error: "We couldn't keep your photo just now. Please try again later." }, 503);
  }
}
