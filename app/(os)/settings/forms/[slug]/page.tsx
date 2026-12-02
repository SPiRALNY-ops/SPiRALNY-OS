import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { FormEditor } from "@/components/settings/form-editor";
import { Skeleton } from "@/components/ui/skeleton";
import { requireUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { ensureForms } from "@/lib/forms/server";
import { formBySlug, recentEntries } from "@/lib/forms/store";
import { momentIn } from "@/lib/leads/moment";

export const metadata: Metadata = { title: "Form" };

/** One form: its questions and wording (with a live preview), where it lives, and what was sent. */
export default function Page({ params }: PageProps<"/settings/forms/[slug]">) {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-10 lg:py-10">
      <Link
        href="/settings#forms"
        className="mb-4 inline-flex min-h-6 items-center gap-1.5 text-sm font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <ArrowLeft aria-hidden className="size-4" />
        Settings
      </Link>
      <Suspense fallback={<Skeleton aria-busy="true" aria-label="Loading the form" className="h-96 w-full rounded-2xl" />}>
        <Content params={params} />
      </Suspense>
    </div>
  );
}

async function Content({ params }: { params: PageProps<"/settings/forms/[slug]">["params"] }) {
  await connection();
  const user = await requireUser();
  const { slug } = await params;
  const db = await getDb();
  await ensureForms(db);
  const form = await formBySlug(db, slug);
  if (!form) notFound();
  const entries = await recentEntries(db, form.id);
  // The address the form is served from: APP_URL in production, this server's own locally.
  const h = await headers();
  const origin = env().APP_URL?.replace(/\/$/, "") ?? `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host")}`;
  const now = new Date();
  return (
    <FormEditor
      form={form}
      origin={origin}
      canEdit={user.role === "owner" || user.role === "opslabs"}
      entries={entries.map((e) => ({ ...e, label: momentIn(new Date(e.at), env().TIMEZONE, now) }))}
    />
  );
}
