import type { Metadata } from "next";
import { TemplatesSection } from "@/components/settings/templates-section";
import { SettingsPage, settingsViewer } from "@/components/settings/settings-page";
import { getDb } from "@/lib/db";
import { listTemplates } from "@/lib/messaging/admin";

export const metadata: Metadata = { title: "Templates" };

export default function Page() {
  return (
    <SettingsPage label="Loading templates">
      <Content />
    </SettingsPage>
  );
}

async function Content() {
  await settingsViewer();
  const templates = await listTemplates(await getDb());
  return <TemplatesSection templates={templates} />;
}
