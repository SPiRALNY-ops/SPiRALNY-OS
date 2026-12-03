import { getSession } from "@/lib/auth/session";
import { UserButton } from "./user-button";

const ROLE_LABEL = { owner: "Owner", team: "Spiral NY team", opslabs: "OpsLabs" } as const;

function initials(name: string): string {
  const parts = name.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

/** Signed-in person, styled for the charcoal sidebar: their menu holds the look and Sign out. Render inside <Suspense>. */
export async function UserMenu() {
  const session = await getSession();
  const user = session.status === "signed-in" ? session.user : null;
  const name = user?.name ?? user?.email ?? "Not signed in";
  // The second line says who this is: the role, or the email when the name already says the role.
  const detail = user ? (user.name && user.name !== ROLE_LABEL[user.role] ? ROLE_LABEL[user.role] : user.email) : null;
  if (!user) return null;
  return <UserButton name={name} detail={detail} initials={initials(name)} />;
}

export function UserMenuSkeleton() {
  return (
    <div className="flex items-center gap-2.5" aria-hidden>
      <span className="size-8 rounded-full bg-sidebar-accent" />
      <div className="flex-1 space-y-1.5">
        <div className="h-3.5 w-28 rounded bg-sidebar-accent" />
        <div className="h-3 w-16 rounded bg-sidebar-accent" />
      </div>
    </div>
  );
}
