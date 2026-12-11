"use client";

import { WentWrong } from "@/components/shell/went-wrong";

/** Shown if Leads can't load: says what happened and offers a retry (Next's error.js convention). */
export default function LeadsError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <WentWrong
        error={error}
        retry={retry}
        title="Leads couldn't load right now"
        words="Nothing was lost; reading the leads failed this time."
        back={null}
      />
    </div>
  );
}
