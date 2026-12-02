import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { connection } from "next/server";
import { AutomationsSection } from "@/components/settings/automations-section";
import { CallsSection } from "@/components/settings/calls-section";
import { FormsSection } from "@/components/settings/forms-section";
import { FieldsSection } from "@/components/settings/fields-section";
import { HighLevelSection } from "@/components/settings/highlevel-section";
import { OptOutsSection } from "@/components/settings/opt-outs-section";
import { ProfileSection } from "@/components/settings/profile-section";
import { SendingSection } from "@/components/settings/sending-section";
import { TagsSection } from "@/components/settings/tags-section";
import { TemplatesSection } from "@/components/settings/templates-section";
import { Skeleton } from "@/components/ui/skeleton";
import { requireUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { allTags } from "@/lib/leads/messaging";
import { listFieldDefs } from "@/lib/leads/custom-fields";
import { highLevelConfig } from "@/lib/highlevel/server";
import { highLevelStatus, type HighLevelStatus } from "@/lib/highlevel/status";
import { momentIn } from "@/lib/leads/moment";
import { storageFromEnv } from "@/lib/storage";
import { listOptOuts, listTemplates, readProfile } from "@/lib/messaging/admin";
import { connections } from "@/lib/messaging/server";
import { ceilingFrom, effectiveModes, readSettings } from "@/lib/messaging/settings";
import { bookedMeetings } from "@/lib/automations/engine";
import { automationFolders, listAutomations } from "@/lib/automations/queries";
import { ensureLibrary } from "@/lib/automations/server";
import { ensureForms } from "@/lib/forms/server";
import { voiceConfig, voiceUrl } from "@/lib/calls/server";
import { listForms } from "@/lib/forms/store";

export const metadata: Metadata = { title: "Settings" };

/** How Spiral OS sends email and texts, each person's own alerts, templates, tags and opt-outs. */
export default function SettingsPage({ searchParams }: PageProps<"/settings">) {
  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 lg:px-10 lg:py-10">
      <header className="mb-8">
        <h1 className="brand-underline text-[1.75rem] leading-tight font-bold tracking-tight sm:text-[2rem]">Settings</h1>
        <p className="mt-3 max-w-2xl text-muted-foreground">How Spiral OS sends email and texts, your own alerts, and the templates, tags and lead fields the team shares.</p>
      </header>
      <Suspense fallback={<SettingsSkeleton />}>
        <SettingsContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function SettingsContent({ searchParams }: { searchParams: PageProps<"/settings">["searchParams"] }) {
  await connection();
  const user = await requireUser();
  const sp = await searchParams;
  const optQ = (Array.isArray(sp.optq) ? sp.optq[0] : sp.optq) ?? "";
  const db = await getDb();
  const e = env();
  await Promise.all([ensureLibrary(db), ensureForms(db)]);
  const [settings, profile, templates, tags, fieldDefs, optOuts, highLevel, automations, forms, folders, meetingsBooked, ringable] = await Promise.all([
    readSettings(db),
    readProfile(db, user.id),
    listTemplates(db),
    allTags(db),
    listFieldDefs(db, { archived: true }),
    listOptOuts(db, { q: optQ, limit: 100 }),
    highLevelStatus(db, { configured: Boolean(highLevelConfig()), storageReady: Boolean(storageFromEnv()) }),
    listAutomations(db),
    listForms(db),
    automationFolders(db),
    bookedMeetings(db),
    db.query<{ user_id: string; name: string; cell_phone: string | null }>(
      "select user_id, coalesce(full_name, email) as name, cell_phone from spiral.profiles where role in ('owner', 'team') order by lower(coalesce(full_name, email))",
    ),
  ]);
  const voice = voiceConfig();
  const modes = effectiveModes(ceilingFrom(e), settings);
  const manager = user.role === "owner" || user.role === "opslabs";
  return (
    <div className="flex flex-col gap-12">
      <SendingSection
        settings={settings}
        ceiling={ceilingFrom(e)}
        connections={connections()}
        mailSender={e.MAIL_SENDER}
        canEdit={manager}
        production={e.NODE_ENV === "production"}
      />
      <Link
        href="/settings/cutover"
        className="flex items-center justify-between gap-4 rounded-2xl bg-sidebar p-4 text-sidebar-foreground transition-opacity hover:opacity-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:p-5"
      >
        <span className="min-w-0">
          <span className="block font-bold">Switching over from HighLevel</span>
          <span className="block text-sm">The checklist: what&apos;s ready, what&apos;s left, and the week side by side.</span>
        </span>
        <ArrowRight aria-hidden className="size-5 shrink-0 text-brand" />
      </Link>
      <HighLevelSection status={highLevel} canEdit={manager} labels={timeLabels(highLevel, e.TIMEZONE)} />
      <AutomationsSection automations={automations} canEdit={manager} folders={folders} meetingsBooked={meetingsBooked} sendingOff={modes.email === "outbox" && modes.sms === "outbox"} />
      <FormsSection forms={forms} />
      <CallsSection
        calls={settings.calls}
        people={ringable.map((r) => ({ id: r.user_id, name: r.name, cell: r.cell_phone }))}
        canEdit={manager}
        status={{ ready: Boolean(voice), number: voice?.number ?? null, webhook: voice ? voiceUrl("") : null }}
      />
      <ProfileSection profile={profile} email={user.email} />
      <TemplatesSection templates={templates} />
      <TagsSection tags={tags} canEdit={manager} />
      <FieldsSection fields={fieldDefs} canEdit={manager} />
      <OptOutsSection data={optOuts} q={optQ} canRemove={manager} />
    </div>
  );
}

/** Every moment the HighLevel section names, worded on the server in New York time ("Today, 3:42 PM"). */
function timeLabels(s: HighLevelStatus, timeZone: string): { at: Record<string, string>; day: Record<string, string> } {
  const now = new Date();
  const runs = [s.current, s.lastPreview, s.lastImport, s.lastChanges, s.failed];
  const moments = [...runs.flatMap((r) => (r ? [r.startedAt, r.finishedAt, r.resumeAfter] : [])), s.firstImportAt].filter((x): x is string => Boolean(x));
  const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone });
  return {
    at: Object.fromEntries(moments.map((m) => [m, momentIn(new Date(m), timeZone, now)])),
    day: Object.fromEntries(moments.map((m) => [m, day.format(new Date(m))])),
  };
}

function SettingsSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading settings" className="flex flex-col gap-6">
      {Array.from({ length: 4 }, (_, i) => (
        <Skeleton key={i} className="h-40 w-full rounded-2xl" />
      ))}
    </div>
  );
}
