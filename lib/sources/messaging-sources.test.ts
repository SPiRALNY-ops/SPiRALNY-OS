/**
 * The provider clients for sending: MIME building and reading, the service-account JWT, the Gmail
 * mailbox client, Twilio's client and webhook signatures, and how each provider's errors are
 * read (refused / try later / may have gone).
 */
import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { classifyGmailError, classifyTwilioError, gmailProvider, SendFailure, twilioProvider } from "@/lib/messaging/providers";
import { DelegationError, parseServiceAccountKey, serviceAccountTokens, signJwt, TOKEN_URL } from "./google-service-account";
import { gmailMailbox, HistoryExpired } from "./gmail-workspace";
import { HttpError, type Fetch } from "./http";
import { addressList, buildMime, decodeHeaderText, encodeHeaderText, firstAddress, formatAddress, parseAddress, readPayload, toRaw } from "./mime";
import { messagesTo, sendSms, twilioSignature, validTwilioSignature } from "./twilio";

/** A fetch that answers from a list of handlers and records every request. */
function fakeFetch(handler: (url: string, init: RequestInit) => { status?: number; body?: unknown } | Promise<{ status?: number; body?: unknown }>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn: Fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const r = await handler(url, init);
    const text = typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {});
    return new Response(text, { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  };
  return { fn, calls };
}

const parts = (mime: string) => {
  const [head, ...rest] = mime.split("\r\n\r\n");
  return { head, body: rest.join("\r\n\r\n") };
};

describe("MIME", () => {
  const base = {
    from: { name: "Marcel from Spiral NY", address: "info@spiralny.com" },
    to: { name: "Jane Doe", address: "jane@x.com" },
    subject: "Your Spiral NY sign-up",
    text: "Hi Jane",
    html: "<p>Hi Jane</p>",
    messageId: "<abc@spiralny.com>",
    date: new Date("2026-12-02T20:00:00Z"),
  };

  it("writes the headers Gmail needs, with CRLF line ends", () => {
    const { head } = parts(buildMime(base));
    expect(head.split("\r\n")).toEqual([
      'From: "Marcel from Spiral NY" <info@spiralny.com>',
      'To: "Jane Doe" <jane@x.com>',
      "Subject: Your Spiral NY sign-up",
      "Date: Wed, 02 Dec 2026 20:00:00 +0000",
      "Message-ID: <abc@spiralny.com>",
      "MIME-Version: 1.0",
      expect.stringMatching(/^Content-Type: multipart\/alternative; boundary="spiral_[0-9a-f]{24}"$/),
    ]);
  });

  it("threads replies and adds the one-click unsubscribe headers", () => {
    const { head } = parts(
      buildMime({
        ...base,
        inReplyTo: "<their@gmail.com>",
        references: "<abc@spiralny.com> <their@gmail.com>",
        listUnsubscribe: { url: "https://os.spiralny.com/api/unsubscribe/T", mailto: "info@spiralny.com?subject=unsubscribe" },
      }),
    );
    expect(head).toContain("In-Reply-To: <their@gmail.com>\r\nReferences: <abc@spiralny.com> <their@gmail.com>");
    expect(head).toContain("List-Unsubscribe: <https://os.spiralny.com/api/unsubscribe/T>, <mailto:info@spiralny.com?subject=unsubscribe>");
    expect(head).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
  });

  it("carries the text and HTML bodies (base64, UTF-8) and reads back what it wrote", () => {
    const mime = buildMime({ ...base, text: "Olá — ünïcode ✓", html: "<p>Olá ✓</p>" });
    const boundary = /boundary="([^"]+)"/.exec(mime)![1];
    const sections = mime.split(`--${boundary}`).slice(1, -1);
    expect(sections).toHaveLength(2);
    const decode = (s: string) => Buffer.from(s.split("\r\n\r\n")[1].replace(/\r\n/g, ""), "base64").toString("utf8");
    expect(sections[0]).toContain("Content-Type: text/plain; charset=UTF-8");
    expect(decode(sections[0])).toBe("Olá — ünïcode ✓");
    expect(decode(sections[1])).toBe("<p>Olá ✓</p>");
    // Base64 lines are at most 76 characters.
    const long = buildMime({ ...base, text: "x".repeat(500) });
    expect(long.split("\r\n").every((l) => l.length <= 998)).toBe(true);
    expect(long.split("\r\n").filter((l) => /^[A-Za-z0-9+/=]{60,}$/.test(l)).every((l) => l.length <= 76)).toBe(true);
  });

  it("wraps attachments in multipart/mixed", () => {
    const mime = buildMime({ ...base, attachments: [{ filename: "Spiral guide.pdf", contentType: "application/pdf", content: Buffer.from("%PDF") }] });
    expect(mime).toMatch(/Content-Type: multipart\/mixed; boundary=/);
    expect(mime).toContain('Content-Disposition: attachment; filename="Spiral guide.pdf"');
    expect(mime).toContain(Buffer.from("%PDF").toString("base64"));
    const odd = buildMime({ ...base, attachments: [{ filename: 'café "plan".pdf', contentType: "application/pdf", content: Buffer.from("x") }] });
    expect(odd).toContain("filename*=UTF-8''caf%C3%A9%20%22plan%22.pdf");
  });

  it("encodes non-English subjects and names, and can't be tricked into extra headers", () => {
    expect(encodeHeaderText("Hello")).toBe("Hello");
    expect(encodeHeaderText("Bienvenue à Spiral")).toBe("=?UTF-8?B?QmllbnZlbnVlIMOgIFNwaXJhbA==?=");
    expect(decodeHeaderText(encodeHeaderText("Bienvenue à Spiral — ✓ ".repeat(4)).replace(/\r\n /g, " "))).toBe(
      "Bienvenue à Spiral — ✓ ".repeat(4).trim(),
    );
    const { head } = parts(buildMime({ ...base, subject: "Hi\r\nBcc: everyone@x.com" }));
    expect(head).toContain("Subject: Hi Bcc: everyone@x.com");
    expect(head.split("\r\n").some((l) => l.startsWith("Bcc:"))).toBe(false);
    expect(formatAddress({ name: 'Jane "JJ" Doe', address: "jane@x.com" })).toBe('"Jane \\"JJ\\" Doe" <jane@x.com>');
    expect(formatAddress({ name: "Zoë", address: "zoe@x.com" })).toBe("=?UTF-8?B?Wm/Dqw==?= <zoe@x.com>");
    expect(() => formatAddress({ address: "not an address" })).toThrow();
    expect(() => formatAddress({ address: "a@b.com\r\nBcc: x@y.com" })).toThrow();
  });

  it("encodes the raw message as base64url", () => {
    expect(toRaw("a?b>c")).toBe(Buffer.from("a?b>c").toString("base64url"));
    expect(toRaw(buildMime(base))).not.toMatch(/[+/=]/);
  });

  it("reads Gmail's parsed payload: bodies, charsets, attachments, headers", () => {
    const b64 = (s: string, enc: BufferEncoding = "utf8") => Buffer.from(s, enc).toString("base64url");
    const read = readPayload({
      mimeType: "multipart/mixed",
      headers: [
        { name: "From", value: "Jane <jane@x.com>" },
        { name: "Subject", value: "first" },
        { name: "subject", value: "second" },
      ],
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [
            { mimeType: "text/plain", headers: [{ name: "Content-Type", value: 'text/plain; charset="iso-8859-1"' }], body: { data: b64("café", "latin1") } },
            { mimeType: "text/html", body: { data: b64("<p>café</p>") } },
          ],
        },
        { mimeType: "image/png", filename: "photo.png", body: { attachmentId: "att1", size: 2048 } },
      ],
    });
    expect(read.text).toBe("café");
    expect(read.html).toBe("<p>café</p>");
    expect(read.attachments).toEqual([{ filename: "photo.png", contentType: "image/png", size: 2048, attachmentId: "att1" }]);
    expect(read.headers.get("subject")).toBe("first");
    expect(readPayload(undefined)).toEqual({ headers: new Map(), text: null, html: null, deliveryStatus: null, attachments: [] });
  });

  it("parses addresses the way mail apps write them", () => {
    expect(parseAddress("Jane Doe <Jane@X.com>")).toEqual({ name: "Jane Doe", address: "jane@x.com" });
    expect(parseAddress('"Doe, Jane" <jane@x.com>')).toEqual({ name: "Doe, Jane", address: "jane@x.com" });
    expect(parseAddress("jane@x.com")).toEqual({ name: null, address: "jane@x.com" });
    expect(parseAddress("=?UTF-8?Q?Zo=C3=AB?= <zoe@x.com>")).toEqual({ name: "Zoë", address: "zoe@x.com" });
    expect(parseAddress("nobody")).toBeNull();
    expect(parseAddress(undefined)).toBeNull();
  });

  it("splits a To/Cc list at its commas, never one inside quotes or brackets", () => {
    expect(firstAddress('"Doe, Jane" <jane@x.com>, bo@y.com')).toEqual({ name: "Doe, Jane", address: "jane@x.com" });
    expect(addressList('"Doe, Jane" <jane@x.com>, Bo <bo@y.com>,')).toEqual([
      { name: "Doe, Jane", address: "jane@x.com" },
      { name: "Bo", address: "bo@y.com" },
    ]);
    // A group can't be read as an address: it stays in the list as null, never dropped.
    expect(addressList("undisclosed-recipients:;")).toEqual([null]);
    expect(addressList(undefined)).toEqual([]);
  });
});

describe("Google service account", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const keyJson = { type: "service_account", client_email: "mail@spiral-os.iam.gserviceaccount.com", private_key: pem, private_key_id: "kid1" };

  it("reads the key as JSON or base64, and refuses anything else", () => {
    expect(parseServiceAccountKey(JSON.stringify(keyJson))).toEqual({ client_email: keyJson.client_email, private_key: pem, private_key_id: "kid1" });
    expect(parseServiceAccountKey(Buffer.from(JSON.stringify(keyJson)).toString("base64"))?.client_email).toBe(keyJson.client_email);
    expect(parseServiceAccountKey(JSON.stringify({ ...keyJson, type: "authorized_user" }))).toBeNull();
    expect(parseServiceAccountKey("{not json")).toBeNull();
    expect(parseServiceAccountKey(undefined)).toBeNull();
  });

  it("signs the JWT Google asks for (RS256, the claims, an hour at most)", () => {
    const jwt = signJwt(parseServiceAccountKey(JSON.stringify(keyJson))!, { scope: "a b", sub: "info@spiralny.com" }, 1_800_000_000);
    const [h, c, sig] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT", kid: "kid1" });
    expect(JSON.parse(Buffer.from(c, "base64url").toString())).toEqual({
      iss: keyJson.client_email,
      scope: "a b",
      aud: TOKEN_URL,
      iat: 1_800_000_000,
      exp: 1_800_003_600,
      sub: "info@spiralny.com",
    });
    expect(createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(sig, "base64url"))).toBe(true);
  });

  it("exchanges it for a token, reuses it until a minute before expiry, and asks only once at a time", async () => {
    let clock = 1_800_000_000_000;
    let n = 0;
    const f = fakeFetch(async (url, init) => {
      expect(url).toBe(TOKEN_URL);
      const form = new URLSearchParams(String(init.body));
      expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
      expect(form.get("assertion")?.split(".")).toHaveLength(3);
      return { body: { access_token: `tok${++n}`, expires_in: 3600 } };
    });
    const tokens = serviceAccountTokens({ fetch: f.fn, key: parseServiceAccountKey(JSON.stringify(keyJson))!, scopes: ["s"], subject: "info@spiralny.com", now: () => clock });
    expect(await Promise.all([tokens.token(), tokens.token()])).toEqual(["tok1", "tok1"]);
    clock += 3_500_000;
    expect(await tokens.token()).toBe("tok1");
    clock += 50_000; // inside the last minute
    expect(await tokens.token()).toBe("tok2");
    expect(f.calls).toHaveLength(2);
  });

  it("says plainly when the Workspace admin hasn't set up delegation", async () => {
    const f = fakeFetch(() => ({ status: 401, body: { error: "unauthorized_client", error_description: "Unauthorized client or scope in request." } }));
    const tokens = serviceAccountTokens({ fetch: f.fn, key: parseServiceAccountKey(JSON.stringify(keyJson))!, scopes: ["s"], subject: "info@spiralny.com" });
    await expect(tokens.token()).rejects.toBeInstanceOf(DelegationError);
    await expect(tokens.token()).rejects.toThrow(/act as info@spiralny\.com/);
  });
});

describe("Gmail mailbox client", () => {
  const tokens = { token: async () => "T" };

  it("sends once (no retries), with the thread, and returns Gmail's ids", async () => {
    const f = fakeFetch(() => ({ body: { id: "m1", threadId: "t1" } }));
    const box = gmailMailbox(f.fn, tokens);
    expect(await box.send("RAW", "t0")).toEqual({ id: "m1", threadId: "t1" });
    expect(f.calls[0].url).toBe("https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
    expect(f.calls[0].init.method).toBe("POST");
    expect(JSON.parse(String(f.calls[0].init.body))).toEqual({ raw: "RAW", threadId: "t0" });
    expect((f.calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer T");
    await box.send("RAW", null);
    expect(JSON.parse(String(f.calls[1].init.body))).toEqual({ raw: "RAW" });

    const failing = fakeFetch(() => ({ status: 503, body: "busy" }));
    await expect(gmailMailbox(failing.fn, tokens).send("RAW")).rejects.toBeInstanceOf(HttpError);
    expect(failing.calls).toHaveLength(1);
  });

  it("collects added messages across history pages, and reports expired history", async () => {
    const f = fakeFetch((url) => {
      const u = new URL(url);
      expect(u.pathname).toBe("/gmail/v1/users/me/history");
      expect(u.searchParams.get("historyTypes")).toBe("messageAdded");
      if (!u.searchParams.get("pageToken"))
        return { body: { history: [{ messagesAdded: [{ message: { id: "a" } }, { message: { id: "b" } }] }], nextPageToken: "p2", historyId: "200" } };
      return { body: { history: [{ messagesAdded: [{ message: { id: "b" } }, { message: { id: "c" } }] }], historyId: "205" } };
    });
    expect(await gmailMailbox(f.fn, tokens).messagesAddedSince("100")).toEqual({ ids: ["a", "b", "c"], historyId: "205" });

    // More pages than one read takes: next time starts after the last record read, not at the newest.
    const busy = fakeFetch((url) => {
      const page = Number(new URL(url).searchParams.get("pageToken") ?? "1");
      return { body: { history: [{ id: String(100 + page), messagesAdded: [{ message: { id: `m${page}` } }] }], nextPageToken: String(page + 1), historyId: "999" } };
    });
    expect(await gmailMailbox(busy.fn, tokens).messagesAddedSince("100", 2)).toEqual({ ids: ["m1", "m2"], historyId: "102" });

    const quiet = fakeFetch(() => ({ body: { historyId: "300" } }));
    expect(await gmailMailbox(quiet.fn, tokens).messagesAddedSince("300")).toEqual({ ids: [], historyId: "300" });

    const expired = fakeFetch(() => ({ status: 404, body: { error: { code: 404 } } }));
    await expect(gmailMailbox(expired.fn, tokens).messagesAddedSince("1")).rejects.toBeInstanceOf(HistoryExpired);
  });

  it("asks for metadata headers only, searches, and decodes attachments", async () => {
    const f = fakeFetch((url) => {
      if (url.includes("/attachments/")) return { body: { size: 3, data: Buffer.from("abc").toString("base64url") } };
      if (url.includes("format=metadata")) return { body: { id: "m1", threadId: "t1" } };
      return { body: { messages: [{ id: "m9", threadId: "t9" }] } };
    });
    const box = gmailMailbox(f.fn, tokens);
    await box.metadata("m1");
    const meta = new URL(f.calls[0].url);
    expect(meta.searchParams.get("format")).toBe("metadata");
    expect(meta.searchParams.getAll("metadataHeaders")).toContain("Auto-Submitted");
    expect(await box.search("rfc822msgid:x@y")).toEqual([{ id: "m9", threadId: "t9" }]);
    expect(new URL(f.calls[1].url).searchParams.get("q")).toBe("rfc822msgid:x@y");
    expect((await box.attachment("m1", "a1")).toString()).toBe("abc");
  });

  it("the provider finds a sent message by its Message-ID", async () => {
    const f = fakeFetch((url) => {
      expect(new URL(url).searchParams.get("q")).toBe("rfc822msgid:id1@spiralny.com");
      return { body: { messages: [{ id: "m1", threadId: "t1" }] } };
    });
    expect(await gmailProvider(gmailMailbox(f.fn, tokens), "info@spiralny.com").findSent("<id1@spiralny.com>")).toEqual({ providerId: "m1", threadKey: "t1" });
  });
});

describe("Gmail errors", () => {
  const kind = (e: unknown) => classifyGmailError(e).kind;
  it("reads each kind of failure", () => {
    expect(kind(new HttpError("Gmail", 400, "Invalid To header"))).toBe("rejected");
    expect(kind(new HttpError("Gmail", 429, ""))).toBe("retry");
    expect(kind(new HttpError("Gmail", 403, '{"error":{"errors":[{"reason":"userRateLimitExceeded"}]}}'))).toBe("retry");
    expect(kind(new HttpError("Gmail", 403, "Delegation denied"))).toBe("retry");
    expect(kind(new HttpError("Gmail", 401, ""))).toBe("retry");
    expect(kind(new DelegationError("no"))).toBe("retry");
    expect(kind(new HttpError("Gmail", 500, "backendError"))).toBe("ambiguous");
    expect(kind(new Error("Gmail could not be reached: The operation was aborted due to timeout"))).toBe("ambiguous");
    const same = new SendFailure("x", "rejected");
    expect(classifyGmailError(same)).toBe(same);
  });
});

describe("Twilio", () => {
  const config = { accountSid: "AC123", apiKeySid: "SK1", apiKeySecret: "sec", authToken: "12345", messagingServiceSid: "MG1" };

  it("computes webhook signatures exactly as Twilio does", () => {
    // Twilio's long-published worked example: Auth Token 12345, this URL and these parameters.
    const params = Object.entries({ CallSid: "CA1234567890ABCDE", Caller: "+12349013030", Digits: "1234", From: "+12349013030", To: "+18005551212" });
    const url = "https://mycompany.com/myapp.php?foo=1&bar=2";
    expect(twilioSignature("12345", url, params)).toBe("0/KCTR6DLpKmkAf8muzZqo1nDgQ=");
    expect(validTwilioSignature("12345", url, params, "0/KCTR6DLpKmkAf8muzZqo1nDgQ=")).toBe(true);
    // Any change to the token, the URL, a value, or a missing header fails.
    expect(validTwilioSignature("54321", url, params, "0/KCTR6DLpKmkAf8muzZqo1nDgQ=")).toBe(false);
    expect(validTwilioSignature("12345", "http://mycompany.com/myapp.php?foo=1&bar=2", params, "0/KCTR6DLpKmkAf8muzZqo1nDgQ=")).toBe(false);
    expect(validTwilioSignature("12345", url, [...params.slice(1), ["CallSid", "CA0"]], "0/KCTR6DLpKmkAf8muzZqo1nDgQ=")).toBe(false);
    expect(validTwilioSignature("12345", url, params, null)).toBe(false);
    expect(validTwilioSignature("12345", url, params, "short")).toBe(false);
  });

  it("sends with the messaging service, Basic auth with the API key, and never retries", async () => {
    const f = fakeFetch(() => ({ status: 201, body: { sid: "SM1", status: "queued", to: "+19175550134", from: null, body: "Hi", date_created: "x", error_code: null } }));
    const res = await sendSms(f.fn, config, { to: "+19175550134", body: "Hi", statusCallback: "https://os.spiralny.com/api/webhooks/twilio/status?m=1" });
    expect(res.sid).toBe("SM1");
    expect(f.calls[0].url).toBe("https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json");
    expect((f.calls[0].init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("SK1:sec").toString("base64")}`);
    expect(Object.fromEntries(new URLSearchParams(String(f.calls[0].init.body)))).toEqual({
      To: "+19175550134",
      MessagingServiceSid: "MG1",
      Body: "Hi",
      StatusCallback: "https://os.spiralny.com/api/webhooks/twilio/status?m=1",
    });
    const failing = fakeFetch(() => ({ status: 500, body: "x" }));
    await expect(sendSms(failing.fn, config, { to: "+1", body: "x" })).rejects.toBeInstanceOf(HttpError);
    expect(failing.calls).toHaveLength(1);
  });

  it("lists messages to a number from a day on", async () => {
    const f = fakeFetch(() => ({ body: { messages: [{ sid: "SM1" }] } }));
    expect(await messagesTo(f.fn, config, "+19175550134", "2026-12-01")).toEqual([{ sid: "SM1" }]);
    const u = new URL(f.calls[0].url);
    expect(u.searchParams.get("To")).toBe("+19175550134");
    expect(u.searchParams.get("DateSent>")).toBe("2026-12-01");
  });

  it("the provider adds our id to the status callback and finds a sent text by its words", async () => {
    const f = fakeFetch((url, init) => {
      if (init.method === "POST") return { status: 201, body: { sid: "SM7", status: "queued", error_code: null } };
      return {
        body: {
          messages: [
            { sid: "SM-old", body: "Hi", date_created: "2026-11-01T00:00:00Z" },
            { sid: "SM-new", body: "Hi", date_created: "2026-12-02T20:00:30Z" },
          ],
        },
      };
    });
    const p = twilioProvider(f.fn, config, "https://os.spiralny.com/api/webhooks/twilio/status");
    expect(await p.send({ id: "abc", to: "+19175550134", body: "Hi" })).toEqual({ providerId: "SM7", providerStatus: "queued" });
    expect(new URLSearchParams(String(f.calls[0].init.body)).get("StatusCallback")).toBe("https://os.spiralny.com/api/webhooks/twilio/status?m=abc");
    expect(await p.findSent({ to: "+19175550134", body: "Hi", since: new Date("2026-12-02T20:00:00Z") })).toEqual({ providerId: "SM-new", providerStatus: undefined });
    expect(await p.findSent({ to: "+19175550134", body: "Bye", since: new Date("2026-12-02T20:00:00Z") })).toBeNull();
  });

  it("reads Twilio's errors: refused, try later, or may have gone", () => {
    const e = (status: number, body: unknown) => classifyTwilioError(new HttpError("Twilio", status, typeof body === "string" ? body : JSON.stringify(body)));
    expect(e(400, { code: 21610, message: "Attempt to send to unsubscribed recipient" })).toMatchObject({
      kind: "rejected",
      code: "21610",
      message: "They replied STOP, so Twilio won't text them.",
    });
    expect(e(400, { code: 21211, message: "Invalid 'To' Phone Number" })).toMatchObject({ kind: "rejected", message: "That isn't a valid phone number." });
    expect(e(400, { code: 21999, message: "Something new" })).toMatchObject({ kind: "rejected", message: "Twilio rejected it: Something new." });
    expect(e(400, "not json")).toMatchObject({ kind: "rejected", code: "400" });
    expect(e(429, {})).toMatchObject({ kind: "retry" });
    expect(e(401, {})).toMatchObject({ kind: "retry" });
    expect(e(503, "")).toMatchObject({ kind: "ambiguous" });
    expect(classifyTwilioError(new Error("Twilio could not be reached"))).toMatchObject({ kind: "ambiguous" });
  });

  it("an error code in a successful answer is a refusal", async () => {
    const f = fakeFetch(() => ({ status: 201, body: { sid: "SM1", status: "failed", error_code: 21614 } }));
    await expect(twilioProvider(f.fn, config, null).send({ id: "a", to: "+1", body: "x" })).rejects.toMatchObject({ kind: "rejected", code: "21614" });
  });
});
