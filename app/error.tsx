"use client";

import { WentWrong } from "@/components/shell/went-wrong";

/** The shell itself failed (the sidebar, Quick find): the note on its own, inside the app's look. */
export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <main className="mx-auto max-w-3xl p-4 sm:p-8">
      <WentWrong error={error} retry={retry} />
    </main>
  );
}
