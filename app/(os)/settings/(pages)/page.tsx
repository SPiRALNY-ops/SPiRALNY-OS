import type { Metadata } from "next";
import { SettingsHome } from "@/components/settings/settings-nav";
import { SettingsPage, SettingsSkeleton, settingsViewer } from "@/components/settings/settings-page";

export const metadata: Metadata = { title: "Settings" };

/** /settings opens Sending for Marcel and OpsLabs, your own alerts for the team. */
export default function Page() {
  return (
    <SettingsPage label="Loading settings">
      <Home />
    </SettingsPage>
  );
}

async function Home() {
  const { manager } = await settingsViewer();
  return (
    <>
      <SettingsSkeleton label="Opening settings" />
      <SettingsHome to={manager ? "/settings/sending" : "/settings/you"} />
    </>
  );
}
