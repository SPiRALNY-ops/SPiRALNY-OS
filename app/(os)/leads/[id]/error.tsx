"use client";

import { WentWrong } from "@/components/shell/went-wrong";

/** A lead's page failed to draw: say so, and offer the way back to the board when retrying can't help. */
export default function LeadError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <WentWrong
        error={error}
        retry={retry}
        title="This lead couldn't load right now"
        words="Nothing was lost; reading this lead failed this time."
        back={{ href: "/leads", label: "Back to Leads" }}
      />
    </div>
  );
}
