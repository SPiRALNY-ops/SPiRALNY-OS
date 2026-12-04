import type { Metadata } from "next";
import { NotHere } from "@/components/shell/not-here";

export const metadata: Metadata = { title: "Not found" };

/** A form address in Settings that isn't one. */
export default function FormSettingsNotFound() {
  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <NotHere title="This form isn't here" body="The address may be mistyped. Every form is in Settings, under Forms." links={[{ href: "/settings/forms", label: "Back to Forms" }]} />
    </div>
  );
}
