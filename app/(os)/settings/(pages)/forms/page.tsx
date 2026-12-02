import type { Metadata } from "next";
import { FormsSection } from "@/components/settings/forms-section";
import { SettingsPage, settingsViewer } from "@/components/settings/settings-page";
import { getDb } from "@/lib/db";
import { ensureForms } from "@/lib/forms/server";
import { listForms } from "@/lib/forms/store";

export const metadata: Metadata = { title: "Forms" };

export default function Page() {
  return (
    <SettingsPage label="Loading forms">
      <Content />
    </SettingsPage>
  );
}

async function Content() {
  await settingsViewer();
  const db = await getDb();
  await ensureForms(db);
  return <FormsSection forms={await listForms(db)} />;
}
