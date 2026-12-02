import { getDb } from "@/lib/db";
import { welcomeToken } from "@/lib/forms/security";
import { formKey } from "@/lib/forms/server";

/**
 * Local development only (404 anywhere else): a lead's Welcome link, as the welcome email would
 * carry it, to try a Welcome form and Onboarding without sending anything.
 *   POST {"kind":"welcome-link","personId":"…","slug":"welcome"}
 */
export async function POST(request: Request) {
  if (process.env.NODE_ENV !== "development") return new Response("Not found", { status: 404 });
  const input = (await request.json().catch(() => ({}))) as Record<string, string>;
  const key = formKey();
  if (!key) return Response.json({ error: "APP_ENCRYPTION_KEY isn't set." }, { status: 503 });
  if (input.kind !== "welcome-link") return Response.json({ error: "kind must be welcome-link." }, { status: 400 });
  const [p] = await (await getDb()).query("select 1 from spiral.people where id = $1", [input.personId]);
  if (!p) return Response.json({ error: "No such lead." }, { status: 404 });
  const slug = /^welcome(-referral|-park-license)?$/.test(input.slug ?? "") ? input.slug : "welcome";
  return Response.json({ url: `/f/${slug}?t=${welcomeToken(input.personId, slug, key)}` });
}
