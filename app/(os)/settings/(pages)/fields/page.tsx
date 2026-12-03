import type { Metadata } from "next";
import { FieldsSection } from "@/components/settings/fields-section";
import { SettingsPage, settingsViewer } from "@/components/settings/settings-page";
import { getDb } from "@/lib/db";
import { listFieldDefs } from "@/lib/leads/custom-fields";

export const metadata: Metadata = { title: "Lead fields" };

export default function Page() {
  return (
    <SettingsPage label="Loading lead fields">
      <Content />
    </SettingsPage>
  );
}

async function Content() {
  const { manager } = await settingsViewer();
  return <FieldsSection fields={await listFieldDefs(await getDb(), { archived: true, used: true })} canEdit={manager} />;
}
