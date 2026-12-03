import { Suspense } from "react";
import { connection } from "next/server";
import { canSee, getSession } from "@/lib/auth/session";
import { unreadCount } from "@/lib/leads/queries";
import { BrandBar, BrandLogo, BrandMark } from "@/components/shell/brand";
import { MobileNav } from "@/components/shell/mobile-nav";
import { NavLinks, NavList } from "@/components/shell/nav-links";
import { QuickFind, QuickFindButton, QuickFindIcon } from "@/components/shell/quick-find";
import { RAIL_SCRIPT, RailToggle } from "@/components/shell/rail-toggle";
import { UserMenu, UserMenuSkeleton } from "@/components/shell/user-menu";

/**
 * The Spiral OS shell, in spiralny.com's look: a charcoal bar carrying the
 * logo (a sidebar on desktop, a top bar with a slide-out menu on phones).
 * The shell is static; anything that reads the session streams in behind Suspense.
 */
export default function OsLayout({ children }: { children: React.ReactNode }) {
  const userMenu = (
    <Suspense fallback={<UserMenuSkeleton />}>
      <UserMenu />
    </Suspense>
  );

  return (
    <div className="min-h-svh lg:grid lg:grid-cols-[232px_1fr] lg:rail:grid-cols-[64px_1fr]">
      {/* Puts a folded sidebar back before the first paint (see RailToggle). */}
      <script dangerouslySetInnerHTML={{ __html: RAIL_SCRIPT }} />
      <aside className="sticky top-0 hidden h-svh flex-col bg-sidebar text-sidebar-foreground lg:flex">
        <div className="flex h-16 shrink-0 items-center px-5 lg:rail:justify-center lg:rail:px-0">
          <BrandLogo className="lg:rail:hidden" />
          <BrandMark className="hidden lg:rail:block" />
        </div>
        <div className="px-3 pb-3 lg:rail:px-2">
          <QuickFindButton />
        </div>
        <div className="flex-1 overflow-x-hidden overflow-y-auto px-3 pb-3 lg:rail:px-2">
          {/* The current tool is marked once the address is known (a lead's page has no prerendered address). */}
          <Suspense fallback={<NavList pathname={null} />}>
            <NavWithCounts />
          </Suspense>
        </div>
        <div className="flex items-center gap-1 border-t border-sidebar-border px-4 py-3.5 lg:rail:flex-col lg:rail:px-2">
          <div className="min-w-0 flex-1 lg:rail:flex-none">{userMenu}</div>
          <RailToggle className="text-sidebar-muted hover:bg-sidebar-accent hover:text-sidebar-foreground" />
        </div>
      </aside>

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-1.5 bg-sidebar px-2 text-sidebar-foreground shadow-sm lg:hidden">
          <MobileNav
            footer={userMenu}
            nav={
              <Suspense fallback={<NavList pathname={null} />}>
                <NavWithCounts />
              </Suspense>
            }
          />
          <BrandBar />
          <QuickFindIcon />
        </header>
        <main className="min-w-0 flex-1">{children}</main>
        <QuickFind />
      </div>
    </div>
  );
}

/** The tools, with how many leads have a reply nobody has opened beside Leads. */
async function NavWithCounts() {
  await connection();
  let leads = 0;
  let settingsHref = "/settings";
  try {
    const session = await getSession();
    if (session.status === "signed-in") {
      settingsHref = session.user.role === "team" ? "/settings/you" : "/settings/sending";
      if (canSee(session.user, "leads")) leads = await unreadCount();
    }
  } catch {
    // The menu must always show; the count comes back on the next page.
  }
  return <NavLinks counts={{ leads }} settingsHref={settingsHref} />;
}
