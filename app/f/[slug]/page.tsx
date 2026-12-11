import type { Metadata } from "next";
import Image from "next/image";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { PublicForm } from "@/components/forms/public-form";
import { getDb } from "@/lib/db";
import { pageStamp, readWelcomeToken } from "@/lib/forms/security";
import { ensureForms, formKey } from "@/lib/forms/server";
import { formBySlug } from "@/lib/forms/store";
import { formatPhone } from "@/lib/leads/format";

export const metadata: Metadata = { title: { absolute: "SPiRALNY" }, robots: { index: false, follow: false } };

/**
 * A Spiral OS form, public (no sign-in): the website's contact form, or a Welcome form opened from
 * its single-use link. Always light, like spiralny.com. With ?embed=1 it's the bare form for the
 * frame on spiralny.com (see-through, so the page around it shows; ?bg=1 keeps the grey), and tells
 * that page its height so the frame never scrolls.
 */
export default function FormPage(props: PageProps<"/f/[slug]">) {
  return (
    <main className="force-light min-h-svh">
      {/* A dark device or a dark Spiral OS choice puts `color-scheme: dark` on <html> (next-themes, inline): the
          form's page stays light all the way out, its scrollbars and fields included, and an embed never gets the
          opaque dark box a browser paints behind a frame whose scheme differs from the page around it. */}
      <style>{`html,body{color-scheme:light!important}`}</style>
      <Suspense fallback={<div className="min-h-svh" />}>
        <Body {...props} />
      </Suspense>
    </main>
  );
}

async function Body({ params, searchParams }: PageProps<"/f/[slug]">) {
  await connection();
  const { slug } = await params;
  const sp = await searchParams;
  const embed = sp.embed === "1";
  // Embedded, the form sits on spiralny.com's own background (?bg=1 keeps Spiral OS's light grey).
  const seeThrough = embed && sp.bg !== "1";
  const token = typeof sp.t === "string" ? sp.t : "";
  const db = await getDb();
  await ensureForms(db);
  const form = await formBySlug(db, slug);
  if (!form) notFound();
  const key = formKey();

  let notice: { title: string; body: string } | null = null;
  let prefill: Record<string, string> = {};
  if (!key) notice = { title: "This form isn't ready yet", body: "Please come back a little later." };
  else if (form.status !== "active") notice = { title: "This form is closed for now", body: "Please get in touch with Spiral NY another way: info@spiralny.com." };
  else if (form.kind === "welcome") {
    const link = token ? readWelcomeToken(token, slug, key) : null;
    if (link === "expired") notice = { title: "This link has expired", body: "Reply to Spiral NY's email and we'll send you a new one." };
    else if (!link) notice = { title: "Open this form from your email", body: "It opens from the link Spiral NY emailed you. If you can't find it, reply to us at info@spiralny.com." };
    else {
      const [used] = await db.query("select 1 from spiral.form_submissions where link_nonce = $1", [link.nonce]);
      const [p] = await db.query<{ full_name: string | null; email: string | null; phone: string | null }>("select full_name, email, phone from spiral.people where id = $1 and removed_at is null", [link.personId]);
      if (used) notice = { title: "You've already sent this form", body: "Thank you! We'll email you when everything is ready." };
      else if (!p) notice = { title: "This link is no longer valid", body: "Reply to Spiral NY's email and we'll send you a new one." };
      else prefill = prefillFor(form.definition.fields, p);
    }
  }

  const content = notice ? (
    <div className="flex flex-col gap-2 py-4 text-center" role="status">
      <h1 className="text-xl font-bold">{notice.title}</h1>
      <p className="text-muted-foreground">{notice.body}</p>
    </div>
  ) : (
    <PublicForm slug={slug} definition={form.definition} stamp={pageStamp(key!)} token={form.kind === "welcome" ? token : ""} prefill={prefill} embed={embed} needsContact={form.kind !== "welcome"} />
  );

  // Embedded in a page of spiralny.com: a comfortable reading width, never edge to edge, and no
  // background of its own (always light, whatever the visitor's device prefers).
  if (embed)
    return (
      <div className="mx-auto w-full max-w-2xl px-4 py-3">
        {seeThrough && <style>{`html,body,main.force-light{background:transparent!important;color-scheme:light!important}`}</style>}
        {content}
      </div>
    );
  return (
    <div className="flex min-h-svh items-start justify-center px-4 py-8 sm:items-center sm:py-12">
      <div className="w-full max-w-xl overflow-hidden rounded-2xl border bg-card shadow-sm">
        <div className="flex justify-center bg-sidebar px-6 py-6">
          <Image src="/brand/spiralny-logo@2x.png" alt="SPiRALNY Real Estate" width={180} height={61} loading="eager" fetchPriority="high" sizes="180px" style={{ width: 180, height: 61, objectFit: "contain" }} />
        </div>
        <div className="p-5 sm:p-8">{content}</div>
      </div>
    </div>
  );
}

/** What Spiral OS already knows about the person the Welcome link is for (they can change it). */
function prefillFor(fields: { key: string; target?: string }[], p: { full_name: string | null; email: string | null; phone: string | null }): Record<string, string> {
  const [first, ...rest] = (p.full_name ?? "").trim().split(/\s+/);
  const known: Record<string, string | null> = {
    full_name: p.full_name,
    first_name: first || null,
    last_name: rest.join(" ") || null,
    email: p.email,
    phone: p.phone ? formatPhone(p.phone) : null,
  };
  const out: Record<string, string> = {};
  for (const f of fields) if (f.target && known[f.target]) out[f.key] = known[f.target]!;
  return out;
}
