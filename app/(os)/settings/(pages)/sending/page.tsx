import type { Metadata } from "next";
import { SendingSection } from "@/components/settings/sending-section";
import { SettingsPage, settingsViewer } from "@/components/settings/settings-page";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { connections } from "@/lib/messaging/server";
import { ceilingFrom, readSettings } from "@/lib/messaging/settings";

export const metadata: Metadata = { title: "Sending" };

export default function Page() {
  return (
    <SettingsPage label="Loading sending">
      <Content />
    </SettingsPage>
  );
}

async function Content() {
  const { manager } = await settingsViewer();
  const e = env();
  const settings = await readSettings(await getDb());
  return (
    <SendingSection
      settings={settings}
      ceiling={ceilingFrom(e)}
      connections={connections()}
      mailSender={e.MAIL_SENDER}
      canEdit={manager}
      production={e.NODE_ENV === "production"}
    />
  );
}
