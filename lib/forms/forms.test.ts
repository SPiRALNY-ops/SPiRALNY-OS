/**
 * Spiral OS's public forms: the definitions and what can't be saved, checking answers, Welcome
 * links and the time trap, the rate limit, photos without their metadata, and whole submissions
 * on embedded Postgres (a new lead, an existing one, a Welcome link used once, the password never
 * kept, the contact form starting its automation).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { processEvents, setMode, syncLibrary, type EngineDeps } from "@/lib/automations/engine";
import { LIBRARY } from "@/lib/automations/library";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import type { Storage } from "@/lib/storage";
import { checkAnswers, personFrom, storedAnswers, usPhone } from "./answers";
import { FORM_LIBRARY, FormDefinitionSchema, formProblems, type FormDefinition } from "./definition";
import { readOrientation, sniff, stripMetadata } from "./photo";
import { allowTry, checkStamp, clientAddress, pageStamp, readWelcomeToken, welcomeToken } from "./security";
import { formBySlug, recentEntries, saveForm, submitEntry, syncForms } from "./store";

const KEY = Buffer.alloc(32, 9);
const ME = "11111111-1111-4111-8111-111111111111";
const contact = FORM_LIBRARY.find((f) => f.slug === "contact")!.definition;
const welcome = FORM_LIBRARY.find((f) => f.slug === "welcome")!.definition;

describe("definitions", () => {
  it("the four forms rebuilt from HighLevel are valid", () => {
    expect(FORM_LIBRARY.map((f) => f.slug)).toEqual(["contact", "welcome", "welcome-referral", "welcome-park-license"]);
    for (const f of FORM_LIBRARY) {
      expect(FormDefinitionSchema.safeParse(f.definition).success, f.slug).toBe(true);
      expect(formProblems(f.kind, f.definition), f.slug).toEqual([]);
    }
    // Park License agents get no accounts, so their form asks for no password.
    expect(FORM_LIBRARY.find((f) => f.slug === "welcome-park-license")!.definition.fields.some((f) => f.type === "password")).toBe(false);
  });

  it("says what can't be saved, in words", () => {
    const with_ = (patch: Partial<FormDefinition>): FormDefinition => ({ ...contact, ...patch });
    expect(formProblems("contact", with_({ fields: [...contact.fields, { ...contact.fields[0], label: "Again" }] }))).toContain("Two fields use the key “full_name”.");
    expect(formProblems("contact", with_({ fields: [...contact.fields, { key: "pick", type: "select", label: "Pick", required: false }] }))).toContain("“Pick” needs at least one choice.");
    expect(formProblems("contact", with_({ fields: [...contact.fields, { key: "password", type: "password", label: "Password", required: true }] }))).toContain("Only Welcome forms can ask for a password.");
    expect(formProblems("contact", with_({ fields: contact.fields.map((f) => (f.type === "sms_consent" ? { ...f, required: true } : f)) }))).toContain(
      "Texting consent can't be required: people must be able to send the form without it.",
    );
    expect(formProblems("contact", with_({ fields: contact.fields.map((f) => ({ ...f, target: undefined })) }))).toContain(
      "The form needs a field that fills their email or phone, so Spiral OS knows who sent it.",
    );
    expect(formProblems("welcome", { ...welcome, fields: welcome.fields.filter((f) => f.type !== "password") })).toContain("A Welcome form that sets up a Google account needs a password field.");
    expect(formProblems("contact", with_({ accounts: ["wordpress"] }))).toContain("Only Welcome forms set up accounts.");
    expect(formProblems("welcome", { ...welcome, fields: welcome.fields.map((f) => (f.type === "password" ? { ...f, required: false } : f)) })).toContain(
      "The password has to be required: their Google account can't be made without it.",
    );
    expect(formProblems("contact", with_({ fields: contact.fields.map((f) => (f.key === "message" ? { ...f, target: "email" as const } : f)) }))).toContain(
      "“How can we help you?” can't fill their email.",
    );
    expect(FormDefinitionSchema.safeParse({ ...contact, links: { privacy: "http://spiralny.com/privacy" } }).success).toBe(false);
    expect(FormDefinitionSchema.safeParse({ ...contact, links: { privacy: "https://spiralny.com/privacy-policy/" } }).success).toBe(true);
  });
});

describe("answers", () => {
  it("checks each answer and tidies it", () => {
    expect(checkAnswers(contact, {})).toEqual({
      ok: false,
      errors: { full_name: "Fill this in to send the form.", email: "Fill this in to send the form.", message: "Fill this in to send the form." },
    });
    const bad = checkAnswers(contact, { full_name: "Jane Roe", email: "jane@", phone: "555-0100", message: "Hi" });
    expect(bad).toEqual({ ok: false, errors: { email: "That doesn't look like an email address.", phone: "Enter a US phone number with its area code." } });
    const good = checkAnswers(contact, { full_name: "  Jane  Roe ", email: "Jane.Roe@Example.COM", phone: "+1 (646) 555-0134", message: "Hi", sms_consent: "on" });
    expect(good).toEqual({ ok: true, values: { full_name: "Jane  Roe", email: "jane.roe@example.com", phone: "6465550134", message: "Hi", sms_consent: true } });
    if (good.ok) {
      expect(personFrom(contact, good.values)).toMatchObject({ fullName: "Jane Roe", email: "jane.roe@example.com", phone: "6465550134" });
      const stored = storedAnswers(contact, good.values, {});
      expect(stored.map((a) => a.key)).toEqual(["full_name", "email", "phone", "message"]); // consent kept on its own
    }
    expect(usPhone("646.555.0134")).toBe("6465550134");
    expect(usPhone("1-646-555-0134")).toBe("6465550134");
    expect(usPhone("046-555-0134")).toBeNull();
    // A name is a name: never a web address that would arrive as a link in Spiral NY's email.
    for (const name of ["evil.example", "Click https://evil.example", "[Jane](https://x.example)", "jane@example.com"])
      expect(checkAnswers(contact, { full_name: name, email: "a@b.example", message: "Hi" }), name).toEqual({ ok: false, errors: { full_name: "Type just your name here." } });
  });

  it("passwords and photos", () => {
    const base = { first_name: "Jane", last_name: "Roe", email: "j@x.com", phone: "6465550134", bio: "Hello", photo: { name: "me.jpg", type: "image/jpeg", size: 2000 } };
    expect(checkAnswers(welcome, { ...base, password: "short" })).toMatchObject({ ok: false, errors: { password: "Use at least 8 characters." } });
    expect(checkAnswers(welcome, { ...base, password: " spaced-out-pass " })).toMatchObject({ ok: false, errors: { password: "Don't start or end it with a space." } });
    expect(checkAnswers(welcome, { ...base, password: "x".repeat(101) })).toMatchObject({ ok: false, errors: { password: "Use at most 100 characters." } });
    expect(checkAnswers(welcome, { ...base, password: "good password 1", photo: { name: "a.gif", type: "image/gif", size: 10 } })).toMatchObject({
      ok: false,
      errors: { photo: "Add a JPEG, PNG or WebP photo." },
    });
    expect(checkAnswers(welcome, { ...base, password: "good password 1", photo: { name: "a.jpg", type: "image/jpeg", size: 11 * 1024 * 1024 } })).toMatchObject({
      ok: false,
      errors: { photo: "The photo is over 10 MB. Add a smaller one." },
    });
    const ok = checkAnswers(welcome, { ...base, password: "good password 1" });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(personFrom(welcome, ok.values).fullName).toBe("Jane Roe");
      const stored = storedAnswers(welcome, ok.values, { photo: { id: "f1", name: "me.jpg" } });
      expect(JSON.stringify(stored)).not.toContain("good password 1");
      expect(stored.find((a) => a.key === "photo")).toEqual({ key: "photo", label: "Upload your professional photo", file: { id: "f1", name: "me.jpg" } });
    }
  });
});

describe("links, the time trap and the rate limit", () => {
  const person = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const now = new Date("2026-12-02T15:00:00Z");

  it("a Welcome link is for one person and one form, and expires", () => {
    const t = welcomeToken(person, "welcome", KEY, now);
    expect(t).toMatch(/^[A-Za-z0-9_-]{59}$/);
    const read = readWelcomeToken(t, "welcome", KEY, now);
    expect(read).toMatchObject({ personId: person });
    expect(readWelcomeToken(t, "welcome-referral", KEY, now)).toBeNull(); // another form
    expect(readWelcomeToken(t, "welcome", Buffer.alloc(32, 1), now)).toBeNull(); // another key
    const flipped = t.slice(0, 10) + (t[10] === "A" ? "B" : "A") + t.slice(11);
    expect(readWelcomeToken(flipped, "welcome", KEY, now)).toBeNull();
    expect(readWelcomeToken(t, "welcome", KEY, new Date(now.getTime() + 61 * 86400_000))).toBe("expired");
    expect(welcomeToken(person, "welcome", KEY, now)).not.toBe(t); // each link has its own nonce
    expect(readWelcomeToken("nonsense", "welcome", KEY, now)).toBeNull();
  });

  it("the time trap: too fast is a bot, a day old is stale, made up is refused", () => {
    const s = pageStamp(KEY, now);
    expect(checkStamp(s, KEY, new Date(now.getTime() + 1000))).toBe("fast");
    expect(checkStamp(s, KEY, new Date(now.getTime() + 60_000))).toBe("ok");
    expect(checkStamp(s, KEY, new Date(now.getTime() + 25 * 3600_000))).toBe("stale");
    // (A middle character: the last one can differ in padding bits alone and decode to the same bytes.)
    const tampered = s.slice(0, 12) + (s[12] === "A" ? "B" : "A") + s.slice(13);
    expect(checkStamp(tampered, KEY, new Date(now.getTime() + 60_000))).toBe("bad");
    expect(checkStamp("", KEY, now)).toBe("bad");
  });

  it("the sender's address is Railway's X-Real-IP, else the right-most one a proxy added", () => {
    expect(clientAddress(new Headers({ "x-real-ip": "198.51.100.7", "x-forwarded-for": "1.2.3.4, 10.0.0.1" }))).toBe("198.51.100.7");
    expect(clientAddress(new Headers({ "x-forwarded-for": "1.2.3.4, 10.0.0.1, 203.0.113.9" }))).toBe("203.0.113.9");
    expect(clientAddress(new Headers({ "x-real-ip": " ", "x-forwarded-for": "203.0.113.9" }))).toBe("203.0.113.9");
    expect(clientAddress(new Headers())).toBe("unknown");
  });

  it("five tries in ten minutes, then wait; others aren't held up", async () => {
    const db = await openPglite();
    await runMigrations(db, { local: true });
    const results = [];
    for (let i = 0; i < 6; i++) results.push(await allowTry(db, "203.0.113.9", KEY, new Date(now.getTime() + i * 1000)));
    expect(results).toEqual([true, true, true, true, true, false]);
    expect(await allowTry(db, "198.51.100.7", KEY, now)).toBe(true);
    expect(await allowTry(db, "203.0.113.9", KEY, new Date(now.getTime() + 11 * 60_000))).toBe(true);
    // The address itself is never stored.
    expect(JSON.stringify(await db.query("select key from spiral.form_hits"))).not.toContain("203.0.113.9");
  });
});

// ---- photos ----------------------------------------------------------------------------------

const bytes = (...parts: (number[] | string | Uint8Array)[]) =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === "string" ? [...Buffer.from(p, "latin1")] : [...p])));
const seg = (marker: number, body: Uint8Array | number[]) => {
  const b = Array.from(body);
  return [0xff, marker, (b.length + 2) >> 8, (b.length + 2) & 0xff, ...b];
};
const has = (b: Uint8Array, s: string) => Buffer.from(b).includes(Buffer.from(s, "latin1"));

function jpegWithExif(orientation: number): Uint8Array {
  // Big-endian TIFF: IFD0 with Orientation and a GPS pointer, then "GPS" data the reader must not keep.
  const tiff = bytes([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8], [0, 2], [0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0], [0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 38], [0, 0, 0, 0], "GPSDATA-40.7N-73.9W");
  return bytes(
    [0xff, 0xd8],
    seg(0xe0, bytes("JFIF\0", [1, 1, 0, 0, 1, 0, 1, 0, 0])),
    seg(0xe1, bytes("Exif\0\0", tiff)),
    seg(0xfe, bytes("secret comment")),
    seg(0xdb, new Array(65).fill(1)),
    [0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0],
    [0x12, 0x34, 0x56, 0xff, 0x00, 0x78],
    [0xff, 0xd9],
  );
}

const chunk = (type: string, data: Uint8Array | number[]) => {
  const d = Array.from(data);
  return [(d.length >>> 24) & 0xff, (d.length >>> 16) & 0xff, (d.length >>> 8) & 0xff, d.length & 0xff, ...Buffer.from(type, "latin1"), ...d, 0, 0, 0, 0];
};
const riff = (type: string, data: number[]) => {
  const d = [...data, ...(data.length % 2 ? [0] : [])];
  return [...Buffer.from(type, "latin1"), data.length & 0xff, (data.length >> 8) & 0xff, 0, 0, ...d];
};

describe("photos", () => {
  it("reads the type from the bytes", () => {
    expect(sniff(jpegWithExif(1))).toBe("image/jpeg");
    expect(sniff(bytes("GIF89a......"))).toBeNull();
    expect(sniff(bytes("<html><body>"))).toBeNull();
    expect(() => stripMetadata(bytes("<svg onload=alert(1)>"))).toThrow("Not a JPEG, PNG or WebP picture.");
  });

  it("a JPEG loses its EXIF (GPS), comments and XMP, keeps its orientation and image data", () => {
    const original = jpegWithExif(6);
    expect(has(original, "GPSDATA")).toBe(true);
    const { bytes: out, type } = stripMetadata(original);
    expect(type).toBe("image/jpeg");
    expect(has(out, "GPSDATA")).toBe(false);
    expect(has(out, "secret comment")).toBe(false);
    expect(has(out, "JFIF")).toBe(true);
    const exifAt = Buffer.from(out).indexOf(Buffer.from("Exif\0\0", "latin1"));
    expect(exifAt).toBeGreaterThan(0);
    expect(readOrientation(out.subarray(exifAt + 6))).toBe(6);
    expect(Buffer.from(out.subarray(-8)).equals(Buffer.from([0x12, 0x34, 0x56, 0xff, 0x00, 0x78, 0xff, 0xd9]))).toBe(true);
    // Upright photos need no EXIF at all.
    expect(has(stripMetadata(jpegWithExif(1)).bytes, "Exif")).toBe(false);
  });

  it("a JPEG keeps a colour profile but not a second embedded picture, metadata between scans, or anything after its end", () => {
    const sos = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0];
    const jpeg = bytes(
      [0xff, 0xd8],
      seg(0xe2, bytes("ICC_PROFILE\0", [1, 1, 9, 9])),
      seg(0xe2, bytes("MPF\0", "GPSDATA-second-picture")),
      seg(0xdb, new Array(65).fill(1)),
      sos,
      [0x11, 0xff, 0x00, 0xff, 0xd0, 0x22],
      seg(0xfe, bytes("comment between scans")),
      seg(0xc4, [0, 1, 2]),
      sos,
      [0x33, 0x44],
      [0xff, 0xd9],
      bytes("PK\u0003\u0004 a whole zip file"),
    );
    const out = stripMetadata(jpeg).bytes;
    expect(has(out, "ICC_PROFILE")).toBe(true);
    expect(has(out, "GPSDATA")).toBe(false);
    expect(has(out, "between scans")).toBe(false);
    expect(has(out, "zip file")).toBe(false);
    expect(Buffer.from(out.subarray(-4)).equals(Buffer.from([0x33, 0x44, 0xff, 0xd9]))).toBe(true);
    // Both scans and the table between them are kept, restart and stuffed bytes untouched.
    expect(Buffer.from(out).indexOf(Buffer.from([0x11, 0xff, 0x00, 0xff, 0xd0, 0x22]))).toBeGreaterThan(0);
    expect(Buffer.from(out).indexOf(Buffer.from([0xff, 0xc4, 0, 5, 0, 1, 2]))).toBeGreaterThan(0);
  });

  it("a PNG loses its text and EXIF chunks", () => {
    const png = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], chunk("IHDR", new Array(13).fill(0)), chunk("tEXt", bytes("Comment\0secret")), chunk("eXIf", bytes("GPSDATA")), chunk("IDAT", [1, 2, 3]), chunk("IEND", []));
    const out = stripMetadata(png).bytes;
    expect(has(out, "secret")).toBe(false);
    expect(has(out, "GPSDATA")).toBe(false);
    expect(has(out, "IDAT")).toBe(true);
    expect(has(out, "IEND")).toBe(true);
  });

  it("a WebP loses its EXIF and XMP chunks, and says so in its header", () => {
    const body = [...Buffer.from("WEBP", "latin1"), ...riff("VP8X", [0x08 | 0x04 | 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0]), ...riff("EXIF", [...Buffer.from("GPSDATA..", "latin1")]), ...riff("XMP ", [...Buffer.from("<x:xmpmeta/>", "latin1")]), ...riff("VP8L", [1, 2, 3, 4])];
    const webp = bytes("RIFF", [body.length & 0xff, (body.length >> 8) & 0xff, 0, 0], body);
    const out = stripMetadata(webp).bytes;
    expect(has(out, "GPSDATA")).toBe(false);
    expect(has(out, "xmpmeta")).toBe(false);
    expect(out[20]).toBe(0x10); // only "has alpha" left
    expect(out[4] | (out[5] << 8)).toBe(out.length - 8);
  });

  it("keeps only what draws the picture: no C2PA manifest, private chunk or JFXX thumbnail", () => {
    const png = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], chunk("IHDR", new Array(13).fill(0)), chunk("caBX", bytes("c2pa GPSDATA")), chunk("prVt", bytes("GPSDATA")), chunk("pHYs", new Array(9).fill(0)), chunk("IDAT", [1, 2, 3]), chunk("IEND", []));
    const p = stripMetadata(png).bytes;
    expect(has(p, "GPSDATA")).toBe(false);
    expect(has(p, "pHYs")).toBe(true);
    const body = [...Buffer.from("WEBP", "latin1"), ...riff("VP8X", new Array(10).fill(0)), ...riff("C2PA", [...Buffer.from("GPSDATA..", "latin1")]), ...riff("VP8L", [1, 2, 3, 4])];
    const w = stripMetadata(bytes("RIFF", [body.length & 0xff, (body.length >> 8) & 0xff, 0, 0], body)).bytes;
    expect(has(w, "GPSDATA")).toBe(false);
    expect(has(w, "VP8L")).toBe(true);
    const thumb = bytes([0xff, 0xd8], seg(0xe1, bytes("Exif\0\0", "GPSDATA-in-thumbnail")), [0xff, 0xd9]);
    const jpeg = bytes([0xff, 0xd8], seg(0xe0, bytes("JFIF\0", [1, 2, 0, 0, 1, 0, 1, 0, 0])), seg(0xe0, bytes("JFXX\0", [0x10], thumb)), seg(0xee, bytes("Adobe", [0, 100, 0, 0, 0, 0, 1])), seg(0xdb, new Array(65).fill(1)), [0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0], [0x11, 0x22], [0xff, 0xd9]);
    const j = stripMetadata(jpeg).bytes;
    expect(has(j, "GPSDATA")).toBe(false);
    expect(has(j, "JFIF")).toBe(true);
    expect(has(j, "Adobe")).toBe(true);
  });
});

// ---- submissions -----------------------------------------------------------------------------

function memoryStorage(): Storage & { files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  return {
    kind: "local",
    files,
    async put(k, b) {
      files.set(k, b);
    },
    async get(k) {
      return (files.get(k) as Uint8Array<ArrayBuffer>) ?? null;
    },
    async remove(k) {
      files.delete(k);
    },
  };
}

describe("submissions", () => {
  let db: Db;
  const now = new Date("2026-12-02T15:00:00Z");
  beforeEach(async () => {
    db = await openPglite();
    await runMigrations(db, { local: true });
    await syncForms(db);
  });

  const checked = (d: FormDefinition, input: Record<string, never> | Record<string, unknown>) => {
    const r = checkAnswers(d, input as never);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    return r.values;
  };

  it("the library is created once and changes made in Settings stay", async () => {
    expect(await syncForms(db)).toBe(0);
    const form = (await formBySlug(db, "contact"))!;
    expect(await saveForm(db, "contact", { name: "Website contact form", status: "active", definition: { ...form.definition, title: "Talk to us" } }, ME)).toEqual({ ok: true });
    expect(await syncForms(db)).toBe(0);
    expect((await formBySlug(db, "contact"))!.definition.title).toBe("Talk to us");
    expect(await saveForm(db, "contact", { name: "X", status: "active", definition: { ...form.definition, fields: [] } }, null)).toMatchObject({ ok: false });
    expect(await saveForm(db, "nope", { name: "X", status: "active", definition: form.definition }, null)).toEqual({ ok: false, error: "That form doesn't exist." });
  });

  it("the contact form makes a lead (or finds them), keeps the answers and the consent, and starts its automation", async () => {
    await syncLibrary(db, LIBRARY);
    const deps: EngineDeps = { db, timeZone: "America/New_York", appUrl: null, encryptionKey: null, mailFrom: "info@spiralny.com", mailboxConnected: false, now: () => new Date() };
    await setMode(db, "contact_form_reply", "on", null);
    const form = (await formBySlug(db, "contact"))!;
    const values = checked(form.definition, { full_name: "Jane Roe", email: "jane@example.com", phone: "(646) 555-0134", message: "Tell me about the 100% plan", sms_consent: "on" });
    const r = await submitEntry(db, null, { form, values, uploads: [], pageUrl: "https://spiralny.com/contact/", now: new Date() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [p] = await db.query<{ full_name: string; email: string; phone: string; origin: string; stage: string }>("select full_name, email, phone, origin, stage from spiral.people where id = $1", [r.personId]);
    expect(p).toEqual({ full_name: "Jane Roe", email: "jane@example.com", phone: "6465550134", origin: "website", stage: "new" });
    const [e] = await db.query<{ answers: { key: string }[]; sms_consent: { agreed: boolean; text: string }; page_url: string }>("select answers, sms_consent, page_url from spiral.form_submissions");
    expect(e.answers.map((a) => a.key)).toEqual(["full_name", "email", "phone", "message"]);
    expect(e.sms_consent).toMatchObject({ agreed: true, text: form.definition.fields.find((f) => f.type === "sms_consent")!.label });
    expect(e.page_url).toBe("https://spiralny.com/contact/");
    const events = await db.query<{ type: string; data: Record<string, unknown> }>("select type, data from spiral.automation_events order by id");
    expect(events.map((x) => [x.type, x.data.via ?? x.data.formKind])).toEqual([
      ["lead.created", "contact_form"],
      ["form.submitted", "contact"],
    ]);
    expect((await processEvents(deps)).started).toBe(1); // the contact form's reply, not the "started your application" nudge
    expect(await db.query("select a.key from spiral.automation_runs r join spiral.automations a on a.id = r.automation_id")).toEqual([{ key: "contact_form_reply" }]);

    // The same person again: found by email, nothing on their record overwritten.
    await db.query("update spiral.people set full_name = 'Jane Q. Roe', edited_fields = array['full_name'] where id = $1", [r.personId]);
    const again = await submitEntry(db, null, { form, values: checked(form.definition, { full_name: "J Roe", email: "JANE@example.com", message: "Me again" }), uploads: [], pageUrl: null, now: new Date(Date.now() + 60_000) });
    expect(again).toMatchObject({ ok: true, personId: r.personId });
    expect((await db.query<{ full_name: string }>("select full_name from spiral.people where id = $1", [r.personId]))[0].full_name).toBe("Jane Q. Roe");
    expect((await recentEntries(db, form.id)).map((x) => x.smsConsent)).toEqual([false, true]);
    // Sent again within a day: kept, but the thanks email and the team's text don't go out twice.
    expect((await db.query<{ starts: boolean }>("select starts from spiral.automation_events where type = 'form.submitted' order by id")).map((x) => x.starts)).toEqual([true, false]);
  });

  it("a number typed into a form for someone already known shows in their history", async () => {
    const [{ id }] = await db.query<{ id: string }>("insert into spiral.people (email, full_name, origin) values ('ann@example.com', 'Ann Lee', 'website') returning id");
    const form = (await formBySlug(db, "contact"))!;
    await submitEntry(db, null, { form, values: checked(form.definition, { full_name: "Ann Lee", email: "ann@example.com", phone: "(646) 555-0199", message: "Hi" }), uploads: [], pageUrl: null, now });
    expect(await db.query("select kind, actor_id, data from spiral.lead_events where person_id = $1", [id])).toEqual([
      { kind: "field", actor_id: null, data: { field: "phone", from: null, to: "6465550199", via: "the contact form" } },
    ]);
  });

  it("a Welcome link works once; the password is never kept; the photo is kept without its metadata", async () => {
    const [{ id: personId }] = await db.query<{ id: string }>("insert into spiral.people (email, full_name, origin) values ('agent@example.com', 'Sam Agent', 'manual') returning id");
    const form = (await formBySlug(db, "welcome"))!;
    const token = welcomeToken(personId, "welcome", KEY, now);
    const link = readWelcomeToken(token, "welcome", KEY, now);
    if (!link || link === "expired") throw new Error("bad link");
    const photo = jpegWithExif(6);
    const values = checked(form.definition, {
      first_name: "Sam",
      last_name: "Agent",
      email: "sam.personal@example.com",
      phone: "6465550199",
      password: "correct horse battery",
      bio: "Brooklyn rentals.",
      photo: { name: "IMG_0001.HEIC.jpg", type: "image/jpeg", size: photo.length },
    });
    const storage = memoryStorage();
    const input = {
      form,
      values,
      uploads: [{ key: "photo", name: "IMG_0001.HEIC.jpg", bytes: photo }],
      link: { personId: link.personId, nonce: link.nonce },
      pageUrl: null,
      now,
      onboarding: { key: KEY, domain: "spiralny.com" },
    };
    expect(await submitEntry(db, null, input)).toEqual({ ok: false, reason: "no_storage", field: "photo" });
    const first = await submitEntry(db, storage, input);
    expect(first).toMatchObject({ ok: true, personId });
    expect(await submitEntry(db, storage, input)).toEqual({ ok: false, reason: "used" });
    expect(await db.query("select count(*)::int as n from spiral.form_submissions")).toEqual([{ n: 1 }]);
    // The person's own email stays; a blank phone is filled.
    expect((await db.query("select email, phone from spiral.people where id = $1", [personId]))[0]).toEqual({ email: "agent@example.com", phone: "6465550199" });
    // The password is nowhere in the database.
    for (const t of ["form_submissions", "automation_events", "people", "files", "lead_events"]) {
      expect(JSON.stringify(await db.query(`select * from spiral.${t}`)), t).not.toContain("correct horse battery");
    }
    const [file] = await db.query<{ filename: string; content_type: string; storage_path: string; label: string }>("select filename, content_type, storage_path, label from spiral.files");
    expect(file).toMatchObject({ filename: "IMG_0001.HEIC.jpg", content_type: "image/jpeg", label: "Upload your professional photo" });
    const kept = storage.files.get(file.storage_path)!;
    expect(has(kept, "GPSDATA")).toBe(false);
    // A picture that isn't one is refused.
    const fake = { ...input, uploads: [{ key: "photo", name: "x.jpg", bytes: bytes("<html>") }], link: { personId, nonce: "another" } };
    expect(await submitEntry(db, storage, fake)).toEqual({ ok: false, reason: "bad_photo", field: "photo" });
  });

  it("a Welcome link for a lead with no email, typed with an email another record has, still goes through", async () => {
    const [{ id: p }] = await db.query<{ id: string }>("insert into spiral.people (phone, full_name, origin) values ('6465550134', 'Jane Roe', 'phone') returning id");
    await db.query("insert into spiral.people (email, full_name, origin) values ('jane.personal@example.com', 'Jane R', 'website')");
    const form = (await formBySlug(db, "welcome-referral"))!;
    const values = checked(form.definition, { first_name: "Jane", last_name: "Roe", email: "jane.personal@example.com", phone: "6465550134", bio: "Bio", photo: { name: "a.jpg", type: "image/jpeg", size: 10 } });
    const r = await submitEntry(db, memoryStorage(), {
      form: { ...form, definition: { ...form.definition, fields: form.definition.fields.filter((f) => f.type !== "photo") } },
      values,
      uploads: [],
      link: { personId: p, nonce: "abcdef0123456789" },
      pageUrl: null,
      now,
      onboarding: { key: KEY, domain: "spiralny.com" },
    });
    expect(r).toMatchObject({ ok: true, personId: p });
    expect(await db.query("select email from spiral.people where id = $1", [p])).toEqual([{ email: null }]);
    expect(await db.query("select personal_email from spiral.onboardings where person_id = $1", [p])).toEqual([{ personal_email: "jane.personal@example.com" }]);
  });
});
