import { PageHeader } from "@/components/shell/page-header";
import { SettingsNav } from "@/components/settings/settings-nav";

/** Every Settings page: the title, the list of pages beside it (a row on phones), then the page. */
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader title="Settings" />
      <div className="mt-6 flex flex-col gap-6 lg:mt-8 lg:flex-row lg:items-start lg:gap-10">
        <SettingsNav />
        <div className="min-w-0 flex-1 lg:max-w-4xl">{children}</div>
      </div>
    </div>
  );
}
