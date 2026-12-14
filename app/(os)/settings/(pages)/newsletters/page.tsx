import type { Metadata } from "next";
import { NewslettersSection } from "@/components/settings/newsletters-section";
import { SettingsPage, settingsViewer } from "@/components/settings/settings-page";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { newslettersWaiting } from "@/lib/newsletters/server";
import { listNewsletters } from "@/lib/newsletters/store";
import { describe } from "@/lib/newsletters/words";

export const metadata: Metadata = { title: "Newsletters" };

export default function Page() {
  return (
    <SettingsPage label="Loading newsletters">
      <Content />
    </SettingsPage>
  );
}

async function Content() {
  const { manager } = await settingsViewer();
  const db = await getDb();
  const [rows, waiting] = await Promise.all([listNewsletters(db), newslettersWaiting(db)]);
  const now = new Date();
  const items = rows.map((r) => ({ id: r.id, name: r.name, subject: r.subject, status: r.status, ...describe(r, env().TIMEZONE, now) }));
  return <NewslettersSection items={items} waiting={waiting} canSend={manager} />;
}
