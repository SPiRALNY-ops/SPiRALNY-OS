import type { Metadata } from "next";
import { AutomationsSection } from "@/components/settings/automations-section";
import { SettingsPage, settingsViewer } from "@/components/settings/settings-page";
import { bookedMeetings } from "@/lib/automations/engine";
import { automationFolders, listAutomations } from "@/lib/automations/queries";
import { ensureLibrary } from "@/lib/automations/server";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { ceilingFrom, effectiveModes, readSettings } from "@/lib/messaging/settings";

export const metadata: Metadata = { title: "Automations" };

export default function Page() {
  return (
    <SettingsPage label="Loading automations">
      <Content />
    </SettingsPage>
  );
}

async function Content() {
  const { manager } = await settingsViewer();
  const db = await getDb();
  await ensureLibrary(db);
  const [automations, folders, meetingsBooked, settings] = await Promise.all([listAutomations(db), automationFolders(db), bookedMeetings(db), readSettings(db)]);
  const modes = effectiveModes(ceilingFrom(env()), settings);
  return (
    <AutomationsSection
      automations={automations}
      canEdit={manager}
      folders={folders}
      meetingsBooked={meetingsBooked}
      sendingOff={modes.email === "outbox" && modes.sms === "outbox"}
    />
  );
}
