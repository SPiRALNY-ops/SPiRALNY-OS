import { connection } from "next/server";
import { env } from "@/lib/env";

/**
 * Liveness check for Railway. Answered at request time and reading the server's settings, so a deploy
 * whose settings can't be read fails it (500) and never takes over from the running one. Touches
 * nothing else (no database), so it stays fast and cheap.
 */
export async function GET() {
  await connection();
  env();
  return Response.json({ ok: true, service: "spiral-os" });
}
