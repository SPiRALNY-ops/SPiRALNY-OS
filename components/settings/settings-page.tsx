import { Suspense } from "react";
import { connection } from "next/server";
import { Skeleton } from "@/components/ui/skeleton";
import { requireUser, type User } from "@/lib/auth/session";

/** Marcel and OpsLabs change the shared settings; the team sees them. */
export const isManager = (u: User) => u.role === "owner" || u.role === "opslabs";

/** The signed-in person, at request time (every Settings page reads the database). */
export async function settingsViewer(): Promise<{ user: User; manager: boolean }> {
  await connection();
  const user = await requireUser();
  return { user, manager: isManager(user) };
}

/** A Settings page: its content streams in behind a skeleton the shape of a page. */
export function SettingsPage({ label, children }: { label: string; children: React.ReactNode }) {
  return <Suspense fallback={<SettingsSkeleton label={label} />}>{children}</Suspense>;
}

export function SettingsSkeleton({ label }: { label: string }) {
  return (
    <div aria-busy="true" aria-label={label} className="flex flex-col gap-5">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-4 w-full max-w-md" />
      <Skeleton className="h-64 w-full rounded-2xl" />
    </div>
  );
}
