import type { Metadata } from "next";
import { ProfileSection } from "@/components/settings/profile-section";
import { SettingsPage, settingsViewer } from "@/components/settings/settings-page";
import { getDb } from "@/lib/db";
import { readProfile } from "@/lib/messaging/admin";

export const metadata: Metadata = { title: "Your alerts and signature" };

export default function Page() {
  return (
    <SettingsPage label="Loading your settings">
      <Content />
    </SettingsPage>
  );
}

async function Content() {
  const { user } = await settingsViewer();
  const profile = await readProfile(await getDb(), user.id);
  return <ProfileSection profile={profile} email={user.email} />;
}
