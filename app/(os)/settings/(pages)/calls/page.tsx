import type { Metadata } from "next";
import { CallsSection } from "@/components/settings/calls-section";
import { SettingsPage, settingsViewer } from "@/components/settings/settings-page";
import { voiceConfig, voiceUrl } from "@/lib/calls/server";
import { callsWithoutALead } from "@/lib/calls/store";
import { env } from "@/lib/env";
import { momentIn } from "@/lib/leads/moment";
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
  const [settings, hidden, ringable] = await Promise.all([
    readSettings(db),
    callsWithoutALead(db),
    db.query<{ user_id: string; name: string; cell_phone: string | null }>(
      "select user_id, coalesce(full_name, email) as name, cell_phone from spiral.profiles where role in ('owner', 'team') order by lower(coalesce(full_name, email))",
    ),
  ]);
  const voice = voiceConfig();
  const now = new Date();
  return (
    <CallsSection
      calls={settings.calls}
      people={ringable.map((r) => ({ id: r.user_id, name: r.name, cell: r.cell_phone }))}
      canEdit={manager}
      status={{ ready: Boolean(voice), number: voice?.number ?? null, webhook: voice ? voiceUrl("") : null }}
      hidden={hidden.map((c) => ({ ...c, when: momentIn(new Date(c.at), env().TIMEZONE, now) }))}
    />
  );
}
