import type { Metadata } from "next";
import { OptOutsSection } from "@/components/settings/opt-outs-section";
import { SettingsPage, settingsViewer } from "@/components/settings/settings-page";
import { getDb } from "@/lib/db";
import { listOptOuts } from "@/lib/messaging/admin";

export const metadata: Metadata = { title: "Opt-outs" };

export default function Page({ searchParams }: PageProps<"/settings/opt-outs">) {
  return (
    <SettingsPage label="Loading opt-outs">
      <Content searchParams={searchParams} />
    </SettingsPage>
  );
}

async function Content({ searchParams }: { searchParams: PageProps<"/settings/opt-outs">["searchParams"] }) {
  const { manager } = await settingsViewer();
  const sp = await searchParams;
  const q = (Array.isArray(sp.optq) ? sp.optq[0] : sp.optq) ?? "";
  return <OptOutsSection data={await listOptOuts(await getDb(), { q, limit: 100 })} q={q} canRemove={manager} />;
}
