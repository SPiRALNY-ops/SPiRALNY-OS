import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { FieldsSection } from "@/components/settings/fields-section";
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
import { listOptOuts, listTemplates, readProfile } from "@/lib/messaging/admin";
import { connections } from "@/lib/messaging/server";
import { ceilingFrom, readSettings } from "@/lib/messaging/settings";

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
  const [settings, profile, templates, tags, fieldDefs, optOuts] = await Promise.all([
    readSettings(db),
    readProfile(db, user.id),
    listTemplates(db),
    allTags(db),
    listFieldDefs(db, { archived: true }),
    listOptOuts(db, { q: optQ, limit: 100 }),
  ]);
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
      <ProfileSection profile={profile} email={user.email} />
      <TemplatesSection templates={templates} />
      <TagsSection tags={tags} canEdit={manager} />
      <FieldsSection fields={fieldDefs} canEdit={manager} />
      <OptOutsSection data={optOuts} q={optQ} canRemove={manager} />
    </div>
  );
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
