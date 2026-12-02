import type { Metadata } from "next";
import { TagsSection } from "@/components/settings/tags-section";
import { SettingsPage, settingsViewer } from "@/components/settings/settings-page";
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
  return <TagsSection tags={await allTags(await getDb())} canEdit={manager} />;
}
