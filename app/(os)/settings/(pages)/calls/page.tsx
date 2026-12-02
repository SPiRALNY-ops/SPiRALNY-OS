import type { Metadata } from "next";
import { CallsSection } from "@/components/settings/calls-section";
import { SettingsPage, settingsViewer } from "@/components/settings/settings-page";
import { voiceConfig, voiceUrl } from "@/lib/calls/server";
import { getDb } from "@/lib/db";
import { readSettings } from "@/lib/messaging/settings";

export const metadata: Metadata = { title: "Calls" };

export default function Page() {
  return (
    <SettingsPage label="Loading calls">
      <Content />
    </SettingsPage>
  );
}

async function Content() {
  const { manager } = await settingsViewer();
  const db = await getDb();
  const [settings, ringable] = await Promise.all([
    readSettings(db),
    db.query<{ user_id: string; name: string; cell_phone: string | null }>(
      "select user_id, coalesce(full_name, email) as name, cell_phone from spiral.profiles where role in ('owner', 'team') order by lower(coalesce(full_name, email))",
    ),
  ]);
  const voice = voiceConfig();
  return (
    <CallsSection
      calls={settings.calls}
      people={ringable.map((r) => ({ id: r.user_id, name: r.name, cell: r.cell_phone }))}
      canEdit={manager}
      status={{ ready: Boolean(voice), number: voice?.number ?? null, webhook: voice ? voiceUrl("") : null }}
    />
  );
}
