import { parseKey } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { unsubscribe } from "@/lib/messaging/optout";
import { readForm } from "@/lib/request-body";

/**
 * Unsubscribe, by POST only (a link checker or preview that opens a GET must never unsubscribe
 * anyone):
 *  - the one-click POST mail apps send from the List-Unsubscribe header (RFC 8058: the body is
 *    "List-Unsubscribe=One-Click"; answered with a plain 200);
 *  - the button on the /u/<token> page (answered with a redirect back to that page).
 */
export async function POST(request: Request, ctx: RouteContext<"/api/unsubscribe/[token]">) {
  const { token } = await ctx.params;
  let key: Buffer;
  try {
    key = parseKey(env().APP_ENCRYPTION_KEY);
  } catch {
    return new Response("Unsubscribe isn't available right now.", { status: 503 });
  }
  const result = await unsubscribe(await getDb(), token, key);
  // Only a word or two is ever sent ("List-Unsubscribe=One-Click", or from=page).
  const form = await readForm(request, 4 * 1024);
  if (form instanceof FormData && form.get("from") === "page") {
    // APP_URL, not the address this server saw: behind Railway's proxy that's an internal one.
    const back = new URL(`/u/${encodeURIComponent(token)}`, env().APP_URL ?? request.url);
    back.searchParams.set("done", result.status === "invalid" ? "invalid" : "1");
    return Response.redirect(back, 303);
  }
  if (result.status === "invalid") return new Response("This unsubscribe link isn't valid.", { status: 404 });
  return new Response("Unsubscribed.", { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
}
