import type { Metadata } from "next";
import { NotHere } from "@/components/shell/not-here";

export const metadata: Metadata = { title: "Not found" };

/** An automation address that isn't one (archived, or mistyped). */
export default function AutomationNotFound() {
  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <NotHere
        title="This automation isn't here"
        body="It may have been archived, or the address is mistyped. Every automation is in Settings, under Automations."
        links={[{ href: "/settings/automations", label: "Back to Automations" }]}
      />
    </div>
  );
}
