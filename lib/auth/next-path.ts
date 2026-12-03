/**
 * Where to go after signing in. Only a path on this site is followed; with none asked for, Marcel
 * and OpsLabs land on Analytics and the team on Leads (Analytics is Marcel's).
 */
export function safeNext(next: string | undefined | null, role?: string): string {
  const home = role === "team" ? "/leads" : "/analytics";
  // Browsers read "\" as "/", so "/\evil.example" is another site; control characters can hide one too.
  if (!next || !next.startsWith("/") || /[\\\u0000-\u001f\u007f]/.test(next)) return home;
  // Resolved against a placeholder origin: anything that leaves it ("//evil.example") is refused.
  const base = "https://spiral-os.invalid";
  let url: URL;
  try {
    url = new URL(next, base);
  } catch {
    return home;
  }
  if (url.origin !== base || url.pathname === "/") return home;
  return `${url.pathname}${url.search}${url.hash}`;
}
