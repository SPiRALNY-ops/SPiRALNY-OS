/**
 * The pure parts of sending: the send gate's rules, merge fields, text-to-HTML, the branded
 * layout, quoted-reply stripping, unsubscribe tokens and settings.
 */
import { describe, expect, it } from "vitest";
import { decide, quietUntil, type GateInput } from "./gate";
import {
  brandedEmailHtml,
  fieldsIn,
  footerText,
  htmlToText,
  merge,
  newPart,
  personalEmailHtml,
  personalEmailText,
  snippetOf,
  textToHtml,
} from "./render";
import { ceilingFrom, DEFAULT_SETTINGS, effectiveModes, MessagingSettings, normalizeAddress } from "./settings";
import { unsubscribeToken, unsubscribeUrls, verifyUnsubscribeToken } from "./unsubscribe";

const NY = "America/New_York";
// Wednesday 2 Dec 2026, 3 PM in New York.
const AFTERNOON = new Date("2026-12-02T20:00:00Z");

const base = (over: Partial<GateInput> = {}): GateInput => ({
  channel: "sms",
  purpose: "conversation",
  to: "+19175550134",
  mode: "live",
  allowlisted: false,
  suppressed: null,
  personRemoved: false,
  quietPolicy: "defer",
  quietHours: { start: 9, end: 20 },
  timeZone: NY,
  now: AFTERNOON,
  maxLateAt: null,
  sentLast24h: 0,
  dailyCap: 1500,
  ...over,
});

describe("the send gate", () => {
  it("sends when nothing stands in the way", () => {
    expect(decide(base())).toEqual({ action: "send" });
    expect(decide(base({ channel: "email", to: "jane@x.com" }))).toEqual({ action: "send" });
  });

  it("cancels with no address, in its own words per channel", () => {
    expect(decide(base({ to: null }))).toMatchObject({ action: "cancel", code: "no_address", reason: "They have no number that can get texts." });
    expect(decide(base({ channel: "email", to: null }))).toMatchObject({ code: "no_address", reason: "They have no email address." });
  });

  it("never sends late", () => {
    const d = decide(base({ maxLateAt: new Date(AFTERNOON.getTime() - 1000) }));
    expect(d).toMatchObject({ action: "cancel", code: "too_late" });
    expect(decide(base({ maxLateAt: new Date(AFTERNOON.getTime() + 1000) }))).toEqual({ action: "send" });
  });

  it("respects an opt-out, saying why", () => {
    expect(decide(base({ suppressed: "stop" }))).toEqual({
      action: "cancel",
      code: "opted_out",
      reason: "They opted out of texts (replied STOP).",
    });
    expect(decide(base({ channel: "email", to: "j@x.com", suppressed: "bounced" }))).toMatchObject({
      reason: "They opted out of emails (the email bounced).",
    });
  });

  it("an opt-out wins even when someone chose to ignore quiet hours or the mode is off", () => {
    expect(decide(base({ suppressed: "stop", quietPolicy: "ignore", mode: "outbox" }))).toMatchObject({ code: "opted_out" });
  });

  it("sends nothing to someone removed from Leads", () => {
    expect(decide(base({ personRemoved: true }))).toMatchObject({ action: "cancel", code: "removed" });
  });

  describe("quiet hours for texts", () => {
    const night = new Date("2026-12-03T02:30:00Z"); // 9:30 PM in New York
    const early = new Date("2026-12-02T12:00:00Z"); // 7 AM

    it("defers to 9 AM their time", () => {
      expect(decide(base({ now: night }))).toEqual({ action: "defer", until: new Date("2026-12-03T14:00:00Z"), reason: "Waiting for quiet hours to end." });
      expect(decide(base({ now: early }))).toMatchObject({ action: "defer", until: new Date("2026-12-02T14:00:00Z") });
    });

    it("the window is start-inclusive, end-exclusive", () => {
      expect(decide(base({ now: new Date("2026-12-02T14:00:00Z") }))).toEqual({ action: "send" }); // 9:00
      expect(decide(base({ now: new Date("2026-12-03T00:59:00Z") }))).toEqual({ action: "send" }); // 7:59 PM
      expect(decide(base({ now: new Date("2026-12-03T01:00:00Z") }))).toMatchObject({ action: "defer" }); // 8:00 PM
    });

    it("skips a reminder that would be stale, or sends now when a person chose to", () => {
      expect(decide(base({ now: night, quietPolicy: "skip" }))).toMatchObject({ action: "cancel", code: "quiet_hours" });
      expect(decide(base({ now: night, quietPolicy: "ignore" }))).toEqual({ action: "send" });
    });

    it("cancels instead of deferring past the message's deadline", () => {
      expect(decide(base({ now: night, maxLateAt: new Date("2026-12-03T05:00:00Z") }))).toMatchObject({ action: "cancel", code: "too_late" });
    });

    it("doesn't apply to email or to alerts for the team", () => {
      expect(decide(base({ now: night, channel: "email", to: "j@x.com" }))).toEqual({ action: "send" });
      expect(decide(base({ now: night, purpose: "alert" }))).toEqual({ action: "send" });
    });

    it("follows the daylight-saving change", () => {
      // Sat 13 Mar 2027, 10 PM EST; the next 9 AM is Sunday, after clocks spring forward (EDT).
      expect(quietUntil(new Date("2027-03-14T03:00:00Z"), { start: 9, end: 20 }, NY)).toEqual(new Date("2027-03-14T13:00:00Z"));
      expect(quietUntil(AFTERNOON, { start: 9, end: 20 }, NY)).toBeNull();
    });
  });

  it("holds email at the daily cap and tries again in ten minutes", () => {
    const d = decide(base({ channel: "email", to: "j@x.com", sentLast24h: 1500 }));
    expect(d).toMatchObject({ action: "defer", until: new Date(AFTERNOON.getTime() + 10 * 60_000) });
    expect(d.action === "defer" && d.reason).toContain("1,500 emails a day");
    expect(decide(base({ channel: "email", to: "j@x.com", sentLast24h: 1499 }))).toEqual({ action: "send" });
    expect(decide(base({ channel: "email", to: "j@x.com", sentLast24h: 1500, maxLateAt: new Date(AFTERNOON.getTime() + 60_000) }))).toMatchObject({
      code: "too_late",
    });
  });

  it("checks the mode last, so outbox mode still shows what would really happen", () => {
    expect(decide(base({ mode: "outbox" }))).toEqual({ action: "hold", reason: "Sending texts is switched off, so nothing was sent." });
    expect(decide(base({ mode: "outbox", channel: "email", to: "j@x.com" }))).toMatchObject({ reason: "Sending email is switched off, so nothing was sent." });
    expect(decide(base({ mode: "allowlist" }))).toMatchObject({ action: "hold" });
    expect(decide(base({ mode: "allowlist", allowlisted: true }))).toEqual({ action: "send" });
    // Quiet hours still defer in outbox mode.
    expect(decide(base({ mode: "outbox", now: new Date("2026-12-03T02:30:00Z") }))).toMatchObject({ action: "defer" });
  });
});

describe("settings and modes", () => {
  it("never lets a test server go live, and the page can only lower the ceiling", () => {
    const dev = ceilingFrom({ NODE_ENV: "development", SENDING_MODE_EMAIL: "live", SENDING_MODE_SMS: "allowlist" });
    expect(dev).toEqual({ email: "allowlist", sms: "allowlist" });
    const prod = ceilingFrom({ NODE_ENV: "production", SENDING_MODE_EMAIL: "live", SENDING_MODE_SMS: "outbox" });
    expect(prod).toEqual({ email: "live", sms: "outbox" });
    const settings = { ...DEFAULT_SETTINGS, modes: { email: "allowlist" as const, sms: "live" as const } };
    expect(effectiveModes(prod, settings)).toEqual({ email: "allowlist", sms: "outbox" });
  });

  it("defaults to the safe settings and rejects nonsense", () => {
    expect(DEFAULT_SETTINGS).toEqual({
      modes: { email: "outbox", sms: "outbox" },
      paused: false,
      quietHours: { start: 9, end: 20 },
      emailDailyCap: 1500,
      companyAddress: "",
      testAddresses: [],
      calls: {
        ringUserId: null,
        ringSeconds: 25,
        recordingNotice: "Thanks for calling SPiRALNY. This call may be recorded.",
        outboundNotice: "This is a call from SPiRALNY. It may be recorded.",
        voicemailGreeting: "Sorry we missed you. Please leave your name, number and a short message after the tone, and we'll call you back.",
      },
    });
    expect(MessagingSettings.safeParse({ quietHours: { start: 20, end: 9 } }).success).toBe(false);
    expect(MessagingSettings.safeParse({ calls: { ringSeconds: 5 } }).success).toBe(false);
    // Settings saved before calls existed read with the call defaults.
    expect(MessagingSettings.parse({ modes: { email: "live", sms: "outbox" } }).calls.ringSeconds).toBe(25);
    expect(MessagingSettings.safeParse({ emailDailyCap: 5000 }).success).toBe(false);
    expect(MessagingSettings.safeParse({ modes: { email: "everything", sms: "live" } }).success).toBe(false);
  });

  it("normalizes addresses the same way everywhere", () => {
    expect(normalizeAddress(" Jane@Example.COM ")).toBe("jane@example.com");
    expect(normalizeAddress("(917) 555-0134")).toBe("+19175550134");
    expect(normalizeAddress("jane@")).toBeNull();
    expect(normalizeAddress("12")).toBeNull();
  });
});

describe("merge fields", () => {
  const ctx = {
    lead: { full_name: "Jane Q Doe", email: "jane@x.com", phone: "9175550134", plan: "100%" as const },
    sender: { name: "Marcel Bellucci", email: "info@spiralny.com" },
  };

  it("fills every field", () => {
    expect(merge("Hi {{first_name}} {{last_name}} ({{full_name}}, {{email}}, {{phone}}), {{plan}}. {{my_first_name}} / {{my_name}}", ctx)).toEqual({
      ok: true,
      text: "Hi Jane Doe (Jane Q Doe, jane@x.com, (917) 555-0134), 100% plan. Marcel / Marcel Bellucci",
    });
  });

  it("understands HighLevel's spelling and spaces inside the braces", () => {
    expect(merge("Hi {{ contact.first_name }}, {{user.first_name}} here", ctx)).toEqual({ ok: true, text: "Hi Jane, Marcel here" });
  });

  it("uses the fallback only when the value is blank", () => {
    const noName = { ...ctx, lead: { ...ctx.lead, full_name: null } };
    expect(merge("Hi {{first_name|there}},", noName)).toEqual({ ok: true, text: "Hi there," });
    expect(merge("Hi {{first_name|there}},", ctx)).toEqual({ ok: true, text: "Hi Jane," });
    expect(merge("Hi {{ last_name | }}!", { ...ctx, lead: { ...ctx.lead, full_name: "Jane" } })).toEqual({ ok: true, text: "Hi !" });
  });

  it("refuses to send 'Hi ,' and names what's wrong", () => {
    const noName = { ...ctx, lead: { ...ctx.lead, full_name: null } };
    expect(merge("Hi {{first_name}},", noName)).toEqual({
      ok: false,
      error: "{{first_name}} is blank for this lead (or isn't a plain name). Fill it in, or give it a fallback like {{first_name|there}}.",
    });
    expect(merge("{{nickname}} and {{zip}}", ctx)).toEqual({ ok: false, error: "Spiral OS doesn't know {{nickname}}, {{zip}}." });
  });

  it("escapes values for HTML templates but not the template itself", () => {
    const html = merge("<b>{{full_name}}</b>", { ...ctx, lead: { ...ctx.lead, full_name: "O'Neil & Co" } }, (s) => s.replace(/&/g, "&amp;"));
    expect(html).toEqual({ ok: true, text: "<b>O'Neil &amp; Co</b>" });
  });

  it("never merges a name that is really a link: the fallback is used", () => {
    for (const name of ["evil.example", "[Click here](https://evil.example)", "www.evil.example", "Jane <b>", "jane@example.com"]) {
      const lead = { ...ctx.lead, full_name: name };
      expect(merge("Hi {{first_name|there}}, {{full_name|friend}}", { ...ctx, lead }), name).toEqual({ ok: true, text: "Hi there, friend" });
    }
    // Real names with dots, dashes and apostrophes are names.
    for (const name of ["J.R. Smith", "Mary-Kate O'Neil", "St. John", "José Núñez"])
      expect(merge("{{full_name}}", { ...ctx, lead: { ...ctx.lead, full_name: name } })).toEqual({ ok: true, text: name });
  });

  it("lists the fields a template uses", () => {
    expect(fieldsIn("Hi {{First_Name|there}} {{contact.email}}")).toEqual(["first_name", "contact.email"]);
  });
});

describe("email bodies", () => {
  it("turns plain text into simple HTML with links, escaping everything else", () => {
    expect(textToHtml("Hi <Jane> & co,\nsee https://spiralny.com/join.\n\n\nThanks")).toBe(
      '<p style="margin:0 0 1em">Hi &lt;Jane&gt; &amp; co,<br>see <a href="https://spiralny.com/join">https://spiralny.com/join</a>.</p><p style="margin:0 0 1em">Thanks</p>',
    );
    expect(textToHtml('x https://a.com/?q="><script>')).not.toContain("<script>");
  });

  it("adds the signature to a person's email, as text and HTML", () => {
    expect(personalEmailText("Hi Jane\r\n", "Marcel\nSpiral NY")).toBe("Hi Jane\n\nMarcel\nSpiral NY");
    expect(personalEmailText("Hi", null)).toBe("Hi");
    expect(personalEmailHtml("Hi", "Marcel")).toContain('<div style="margin-top:1.25em;color:#555555"><p style="margin:0 0 1em">Marcel</p></div>');
    expect(personalEmailHtml("Hi", "  ")).not.toContain("margin-top");
  });

  it("wraps automated email in the brand with the unsubscribe footer", () => {
    const html = brandedEmailHtml({
      bodyHtml: "<p>Welcome</p>",
      footer: { unsubscribeUrl: "https://os.spiralny.com/u/abc", companyAddress: "575 Fifth Ave, New York, NY" },
      logoUrl: "https://os.spiralny.com/brand/logo.png",
      preheader: "Your next step",
    });
    expect(html).toContain("#252526");
    expect(html).toContain("#f26033");
    expect(html).toContain('href="https://os.spiralny.com/u/abc"');
    expect(html).toContain("575 Fifth Ave, New York, NY");
    expect(html).toContain("Your next step");
    expect(brandedEmailHtml({ bodyHtml: "x", footer: { unsubscribeUrl: null, companyAddress: "" }, logoUrl: null })).toContain(">SPiRALNY<");
    expect(footerText({ unsubscribeUrl: "https://u", companyAddress: "575 Fifth Ave" })).toBe(
      "575 Fifth Ave\nYou're getting this because you were in touch with Spiral NY.\nUnsubscribe: https://u",
    );
  });

  it("keeps only the new part of a reply", () => {
    expect(newPart("Sounds good!\n\nOn Tue, Dec 1, 2026 at 3:05 PM Marcel <info@spiralny.com> wrote:\n> Hi Jane")).toBe("Sounds good!");
    expect(newPart("Yes\nOn Tue, Dec 1, 2026 at 3:05 PM Marcel Bellucci <info@spiralny.com>\nwrote:\n> old")).toBe("Yes");
    expect(newPart("Thanks\n\n-----Original Message-----\nFrom: x")).toBe("Thanks");
    expect(newPart("Ok\n\nFrom: Spiral NY <info@spiralny.com>\nSent: Monday\nTo: me\nSubject: Hi")).toBe("Ok");
    expect(newPart("Line one\n> quoted\nLine two")).toBe("Line one\nLine two");
    // "From:" in a normal sentence isn't a quoted block.
    expect(newPart("From: the desk of Jane\nI'm in.")).toBe("From: the desk of Jane\nI'm in.");
  });

  it("makes short snippets and reads HTML-only email", () => {
    expect(snippetOf("  a\n\n b  ")).toBe("a b");
    const long = "word ".repeat(60);
    expect(snippetOf(long).length).toBeLessThanOrEqual(141);
    expect(snippetOf(long).endsWith("…")).toBe(true);
    expect(htmlToText("<style>x{}</style><p>Hi&nbsp;<b>Jane</b></p><p>A &amp; B</p>")).toBe("Hi Jane\nA & B");
  });
});

describe("unsubscribe links", () => {
  const key = Buffer.alloc(32, 7);
  const id = "3f2b6a1e-8c4d-4e2f-9a7b-1c2d3e4f5a6b";

  it("round-trips the message id and rejects anything altered or foreign", () => {
    const token = unsubscribeToken(id, key);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(verifyUnsubscribeToken(token, key)).toBe(id);
    expect(verifyUnsubscribeToken(token, Buffer.alloc(32, 8))).toBeNull();
    const flipped = token.slice(0, -2) + (token.at(-2) === "A" ? "B" : "A") + token.at(-1);
    expect(verifyUnsubscribeToken(flipped, key)).toBeNull();
    expect(verifyUnsubscribeToken("short", key)).toBeNull();
    expect(verifyUnsubscribeToken("../../etc/passwd/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", key)).toBeNull();
    expect(() => unsubscribeToken("not-a-uuid", key)).toThrow();
  });

  it("builds the page and one-click addresses", () => {
    expect(unsubscribeUrls("https://os.spiralny.com/", "TOKEN")).toEqual({
      page: "https://os.spiralny.com/u/TOKEN",
      oneClick: "https://os.spiralny.com/api/unsubscribe/TOKEN",
    });
  });
});
