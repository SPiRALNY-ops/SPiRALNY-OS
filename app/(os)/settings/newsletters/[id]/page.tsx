import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { NewsletterEditor } from "@/components/settings/newsletter-editor";
import { Skeleton } from "@/components/ui/skeleton";
import { isManager, requireUser } from "@/lib/auth/session";
import { todayIn } from "@/lib/analytics/range";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { nextMorning } from "@/lib/leads/moment";
import { hasPostalAddress, readSettings } from "@/lib/messaging/settings";
import { newslettersWaiting } from "@/lib/newsletters/server";
import { countAudience, newsletterById, recipients, tagChoices } from "@/lib/newsletters/store";
import { describe } from "@/lib/newsletters/words";
import { wallTime } from "@/lib/time";

export const metadata: Metadata = { title: "Newsletter" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One newsletter: its words and who gets it (with a live preview) while it's a draft; then how it went. */
export default function Page({ params }: PageProps<"/settings/newsletters/[id]">) {
  return (
    <div className="w-full px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <Link
        href="/settings/newsletters"
        className="mb-4 inline-flex min-h-6 items-center gap-1.5 text-sm font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <ArrowLeft aria-hidden className="size-4" />
        Newsletters
      </Link>
      <Suspense fallback={<Skeleton aria-busy="true" aria-label="Loading the newsletter" className="h-96 w-full rounded-2xl" />}>
        <Content params={params} />
      </Suspense>
    </div>
  );
}

async function Content({ params }: { params: PageProps<"/settings/newsletters/[id]">["params"] }) {
  await connection();
  const user = await requireUser();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const db = await getDb();
  const newsletter = await newsletterById(db, id);
  if (!newsletter) notFound();
  const tz = env().TIMEZONE;
  const now = new Date();
  const [count, tags, settings, waiting, people] = await Promise.all([
    countAudience(db, newsletter.audience),
    tagChoices(db),
    readSettings(db),
    newslettersWaiting(db),
    newsletter.startedAt ? recipients(db, id) : Promise.resolve([]),
  ]);
  const morning = wallTime(tz, nextMorning(now, tz));
  return (
    <NewsletterEditor
      newsletter={newsletter}
      described={describe(newsletter, tz, now)}
      count={count}
      tags={tags}
      canSend={isManager(user)}
      waiting={waiting}
      companyAddress={settings.companyAddress}
      hasPostal={hasPostalAddress(settings)}
      dailyCap={settings.emailDailyCap}
      mailFrom={env().MAIL_SENDER}
      people={people}
      today={todayIn(tz, now)}
      later={{ day: morning.day, time: `${String(morning.hour).padStart(2, "0")}:${String(morning.minute).padStart(2, "0")}` }}
    />
  );
}
