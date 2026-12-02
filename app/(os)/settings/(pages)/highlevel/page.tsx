import type { Metadata } from "next";
import { HighLevelSection } from "@/components/settings/highlevel-section";
import { SettingsPage, settingsViewer } from "@/components/settings/settings-page";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { highLevelConfig } from "@/lib/highlevel/server";
import { highLevelStatus, type HighLevelStatus } from "@/lib/highlevel/status";
import { momentIn } from "@/lib/leads/moment";
import { storageFromEnv } from "@/lib/storage";

export const metadata: Metadata = { title: "Bringing leads over from HighLevel" };

export default function Page() {
  return (
    <SettingsPage label="Loading the HighLevel import">
      <Content />
    </SettingsPage>
  );
}

async function Content() {
  const { manager } = await settingsViewer();
  const status = await highLevelStatus(await getDb(), { configured: Boolean(highLevelConfig()), storageReady: Boolean(storageFromEnv()) });
  return <HighLevelSection status={status} canEdit={manager} labels={timeLabels(status, env().TIMEZONE)} />;
}

/** Every moment the page names, worded on the server in New York time ("Today, 3:42 PM"). */
function timeLabels(s: HighLevelStatus, timeZone: string): { at: Record<string, string>; day: Record<string, string> } {
  const now = new Date();
  const runs = [s.current, s.lastPreview, s.lastImport, s.lastChanges, s.failed];
  const moments = [...runs.flatMap((r) => (r ? [r.startedAt, r.finishedAt, r.resumeAfter] : [])), s.firstImportAt].filter((x): x is string => Boolean(x));
  const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone });
  return {
    at: Object.fromEntries(moments.map((m) => [m, momentIn(new Date(m), timeZone, now)])),
    day: Object.fromEntries(moments.map((m) => [m, day.format(new Date(m))])),
  };
}
