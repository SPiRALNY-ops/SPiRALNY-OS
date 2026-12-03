/**
 * Whether a name is just a name. Anyone can type anything into a public form, and a "name" that is
 * a web address ("evil.example", "[Click](https://…)") would arrive as a link in Spiral NY's own
 * email or text. Such a name is never merged: the fallback ("there") is used instead.
 */
export function plainName(s: string | null | undefined): boolean {
  if (!s) return true;
  return !/:\/\/|www\.|[@[\]<>/\\{}|]|[\p{L}\p{N}]\.\p{L}{2,}/iu.test(s);
}
