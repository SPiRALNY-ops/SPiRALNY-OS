import { PageHeader } from "@/components/shell/page-header";
import { SettingsNav } from "@/components/settings/settings-nav";

/**
 * Every Settings page: a panel beside the sidebar with the title and the list of pages (a row of
 * links on phones), then the page itself using the rest of the width.
 */
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-svh flex-col lg:flex-row">
      <aside className="border-b bg-card px-4 pt-3 pb-3 sm:px-6 lg:sticky lg:top-0 lg:h-svh lg:w-52 lg:shrink-0 lg:overflow-y-auto lg:border-r lg:border-b-0 lg:px-3 lg:pt-7 lg:pb-6">
        {/* On a phone the row of links says where you are; the page's own title follows. */}
        <PageHeader title="Settings" className="max-lg:sr-only lg:px-3" />
        <SettingsNav className="lg:mt-7" />
      </aside>
      <div className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
        <div className="max-w-[1680px]">{children}</div>
      </div>
    </div>
  );
}
