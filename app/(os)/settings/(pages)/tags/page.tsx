import type { Metadata } from "next";
import { TagsSection } from "@/components/settings/tags-section";
import { SettingsPage, settingsViewer } from "@/components/settings/settings-page";
import { automationsByTag } from "@/lib/automations/queries";
import { getDb } from "@/lib/db";
import { allTags } from "@/lib/leads/messaging";

export const metadata: Metadata = { title: "Tags" };

export default function Page() {
  return (
    <SettingsPage label="Loading tags">
      <Content />
    </SettingsPage>
  );
}

async function Content() {
  const { manager } = await settingsViewer();
  const db = await getDb();
  const [tags, starts] = await Promise.all([allTags(db), automationsByTag(db)]);
  return <TagsSection tags={tags.map((t) => ({ ...t, starts: starts.get(t.name), ends: starts.ends(t.name) }))} canEdit={manager} />;
}
