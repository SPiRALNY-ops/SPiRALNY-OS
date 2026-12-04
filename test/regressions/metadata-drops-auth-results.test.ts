/**
 * importOne (lib/messaging/inbound.ts) decides whether mail that says it's from info@ (without
 * Gmail's SENT label) is really Spiral NY's with verifiedSender(meta.payload.headers), but those
 * headers come from users.messages.get?format=metadata with metadataHeaders = METADATA_HEADERS,
 * and Gmail then returns only the headers named ("When given and format is METADATA, only include
 * headers specified"). Authentication-Results isn't named, so the verdict is never there and every
 * such email is skipped, however well it authenticated.
 */
import { expect, it } from "vitest";
import { gmailMailbox } from "@/lib/sources/gmail-workspace";
import { verifiedSender } from "@/lib/sources/mail-auth";
import type { Fetch } from "@/lib/sources/http";

it("the metadata read keeps Gmail's own Authentication-Results, so a real info@ email can be verified", async () => {
  const all = [
    { name: "Authentication-Results", value: "mx.google.com; dkim=pass header.i=@spiralny.com; spf=pass smtp.mailfrom=info@spiralny.com; dmarc=pass header.from=spiralny.com" },
    { name: "From", value: "Spiral NY <info@spiralny.com>" },
    { name: "To", value: "jane@example.com" },
    { name: "Subject", value: "Your appointment" },
  ];
  // Gmail's metadata format: only the headers asked for come back.
  const fetchFn = (async (input: string) => {
    const url = new URL(String(input));
    const wanted = new Set(url.searchParams.getAll("metadataHeaders").map((h) => h.toLowerCase()));
    const headers = url.searchParams.get("format") === "metadata" ? all.filter((h) => wanted.has(h.name.toLowerCase())) : all;
    return new Response(JSON.stringify({ id: "m1", threadId: "t1", labelIds: ["INBOX"], payload: { headers } }), { status: 200 });
  }) as unknown as Fetch;
  const box = gmailMailbox(fetchFn, { token: async () => "t" });
  const meta = await box.metadata("m1");
  expect(verifiedSender(meta.payload?.headers ?? [], ["info@spiralny.com"]).verified).toBe(true);
});
