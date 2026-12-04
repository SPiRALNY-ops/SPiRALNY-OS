"use client";

import { WentWrong } from "@/components/shell/went-wrong";

/** Any page in the signed-in shell that failed to draw (Leads, Analytics, Settings and Onboarding have their own). */
export default function OsError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <WentWrong error={error} retry={retry} />
    </div>
  );
}
