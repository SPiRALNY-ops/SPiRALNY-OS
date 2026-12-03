import type { Metadata } from "next";
import { OptOutsSection } from "@/components/settings/opt-outs-section";
import { SettingsPage, settingsViewer } from "@/components/settings/settings-page";
import { getDb } from "@/lib/db";
import { listOptOuts } from "@/lib/messaging/admin";
import { OPT_OUTS_PAGE } from "@/lib/messaging/types";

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
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const q = one(sp.optq).slice(0, 200);
  const page = Math.min(Math.max(1, Math.floor(Number(one(sp.page)) || 1)), 10_000);
  const data = await listOptOuts(await getDb(), { q, limit: OPT_OUTS_PAGE, offset: (page - 1) * OPT_OUTS_PAGE });
  return <OptOutsSection data={data} q={q} page={page} canRemove={manager} />;
}
