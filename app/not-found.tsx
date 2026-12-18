import type { Metadata } from "next";
import Image from "next/image";
import { NotHere } from "@/components/shell/not-here";

export const metadata: Metadata = { title: "Not found" };

/** Any other address that doesn't exist: the logo bar, then the same note and the way back. */
export default function NotFound() {
  return (
    <div className="min-h-svh">
      <header className="flex h-14 items-center bg-sidebar px-4">
        <Image src="/brand/spiralny-logo@2x.png" alt="SPiRALNY Real Estate" width={94} height={32} style={{ width: 94, height: 32, objectFit: "contain" }} />
      </header>
      <main className="mx-auto max-w-3xl p-4 sm:p-8">
        {/* No menu on this page (it's outside the signed-in shell), so the ways back are the buttons. */}
        <NotHere
          body="The address may be mistyped, or the page has moved."
          links={[
            { href: "/leads", label: "Go to Leads" },
            { href: "/analytics", label: "Go to Analytics" },
            { href: "/onboarding", label: "Go to Onboarding" },
          ]}
        />
      </main>
    </div>
  );
}
