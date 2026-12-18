/**
 * Files on automation emails, and the new agent's agreement and W-9 (asked for by Spiral NY,
 * 2026-12-15): the rules (PDFs only, small enough for one Gmail request), the upload (checked by its
 * bytes, a replaced file's bytes kept), the guards (no Test or On, and no live publish, while a file
 * an email carries isn't uploaded), and the whole flow on embedded Postgres with a clock the tests
 * move: each plan's PDF 15 minutes after the sign-up, reminders at 3 and 7 days with the files again,
 * a task at 10 days, and the tag "Documents received" or an opt-out ending it; then the outbox hands
 * Gmail the exact bytes under the name the team gave them. It also starts on a welcome tag (Spiral NY,
 * 2026-12-16: "agents who sign up on the website and agents who got tagged with the Welcome email"), once
 * per person, the tag choosing the packet when no plan is on file.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "@/lib/db/drivers";
import { runMigrations } from "@/lib/db/migrate";
import type { Db } from "@/lib/db/types";
import { importMail } from "@/lib/messaging/inbound";
import { dispatch, suppress } from "@/lib/messaging/outbox";
import type { EmailProvider, OutgoingEmail } from "@/lib/messaging/providers";
import { DEFAULT_SETTINGS, writeSettings } from "@/lib/messaging/settings";
import { localStorageAt, type Storage } from "@/lib/storage";
import type { GmailFullMessage, Mailbox } from "@/lib/sources/gmail-workspace";
import { buildMime } from "@/lib/sources/mime";
import { writeMarker } from "@/lib/sync/lease";
import { addTag } from "@/lib/leads/messaging";
import { attachmentName, emailsWithFiles, fileKeyFor, fileProblems, isPdf, labelFromFilename, MAX_EMAIL_FILES_BYTES, MAX_FILE_BYTES, sizeWords } from "./attachments";
import { publishDraft, saveDraft } from "./builder";
import { buildHistory } from "@/lib/leads/history";
import { attachedFiles, DefinitionSchema, goalWords, MAX_ALSO, replyAddressProblem, startsOf, type Condition, type Definition, type Step } from "./definition";
import { describeCondition, describeStep, describeTrigger } from "./describe";
import { dryRun } from "./dry-run";
import { checkDefinition, processEvents, runDue, setMode, syncLibrary, type EngineDeps } from "./engine";
import { emit } from "./events";
import { automationFiles, filesNeeded, uploadAutomationFile } from "./files";
import { DOCUMENTS_BACK_TO, DOCUMENTS_PHONE, DOCUMENTS_RECEIVED, LIBRARY, WELCOME_TAGS } from "./library";
import { automationRuns, automationsByTag, labelRuns, personRuns, runTotals } from "./queries";
import { lastAction, runGroup, runGroupWords } from "./run-filters";
import { evaluate, type LeadState } from "./state";
import { definitionProblems } from "./validate";

const TZ = "America/New_York";
const ME = "11111111-1111-4111-8111-111111111111";
const GENE = "22222222-2222-4222-8222-222222222222";
const KEY = Buffer.alloc(32, 7);
const pdf = (words: string, size = 0) => {
  const head = Buffer.from(`%PDF-1.7\n% ${words}\n`);
  return size > head.length ? Buffer.concat([head, Buffer.alloc(size - head.length, 32)]) : head;
};

const email = (over: Partial<Extract<Step, { type: "email" }>> = {}): Extract<Step, { type: "email" }> => ({
  id: "e",
  type: "email",
  subject: "Your documents",
  body: "Hi {{first_name|there}}",
  maxLateMinutes: 60,
  ...over,
});

// ---------------------------------------------------------------------------------------------

describe("the rules for files", () => {
  it("knows a PDF by its bytes, not its name", () => {
    expect(isPdf(pdf("agreement"))).toBe(true);
    expect(isPdf(Buffer.concat([Buffer.from("\xef\xbb\xbf junk "), pdf("late header")]))).toBe(true); // readers allow a little before it
    expect(isPdf(Buffer.from("<html><script>alert(1)</script>"))).toBe(false);
    expect(isPdf(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(false); // a JPEG
    expect(isPdf(Buffer.concat([Buffer.alloc(2000, 32), pdf("too far in")]))).toBe(false);
  });

  it("names files the way the lead will see them", () => {
    expect(attachmentName("SPiRALNY Park Your License agreement and W-9")).toBe("SPiRALNY Park Your License agreement and W-9.pdf");
    expect(attachmentName("W-9.pdf")).toBe("W-9.pdf");
    expect(attachmentName('../../etc/"passwd"\n')).toBe(".. .. etc passwd.pdf");
    expect(attachmentName("   ")).toBe("Document.pdf");
    expect(labelFromFilename("C:\\Users\\Marcel\\Park_Your_License - W9 (1).pdf")).toBe("Park Your License - W9");
    expect(labelFromFilename(".pdf")).toBe("Document");
    expect(fileKeyFor("Park Your License agreement", [])).toBe("park_your_license_agreement");
    expect(fileKeyFor("Park Your License agreement", ["park_your_license_agreement"])).toBe("park_your_license_agreement_2");
    expect(fileKeyFor("2024 W-9", [])).toBe("file_2024_w_9");
    expect(fileKeyFor("¡¡¡", [])).toBe("file");
    expect(sizeWords(300 * 1024)).toBe("300 KB");
    expect(sizeWords(MAX_FILE_BYTES)).toBe("2 MB");
    expect(sizeWords(MAX_EMAIL_FILES_BYTES)).toBe("2.5 MB");
  });

  it("checks a definition's files: every one an email carries is in the list, once", () => {
    const base = { trigger: { event: "tag.added" }, files: [{ key: "w9", label: "Form W-9" }], steps: [email({ attachments: ["w9"] })] };
    expect(checkDefinition(base)).toMatchObject({ ok: true });
    expect(definitionProblems({ ...base, files: [] })).toEqual(["Step 1 (Email): it carries a file that was removed from Files."]);
    expect(definitionProblems({ ...base, files: [{ key: "w9", label: " " }] })).toEqual(["File 1 has no name (Details, Files)."]);
    expect(checkDefinition({ ...base, steps: [email({ attachments: ["w9", "w9"] })] })).toMatchObject({ ok: false, error: expect.stringContaining("the same file twice") });
    expect(checkDefinition({ ...base, files: [...base.files, { key: "w9", label: "Again" }] })).toMatchObject({ ok: false, error: expect.stringContaining("Two files") });
    expect(definitionProblems({ ...base, steps: [email({ attachments: ["w9", "a", "b", "c"] })], files: ["w9", "a", "b", "c"].map((key) => ({ key, label: key })) })).toEqual([
      "Step 1 (Email): an email can carry at most 3 files.",
    ]);
    // Without files a definition is as before (the library's other automations don't change).
    expect(checkDefinition({ trigger: { event: "tag.added" }, steps: [email()] })).toMatchObject({ ok: true, definition: expect.not.objectContaining({ files: expect.anything() }) });
  });

  it("finds the files on every path, says what's missing, and what's too large", () => {
    const steps: Step[] = [
      { id: "i", type: "if", when: { hasEmail: true }, then: [email({ id: "a", attachments: ["one"] })], else: [email({ id: "b", subject: "Both", attachments: ["one", "two"] })] },
    ];
    expect([...attachedFiles(steps)]).toEqual(["one", "two"]);
    // A half-written draft (an if with no paths yet) is walked without tripping.
    const half = [{ id: "h", type: "if" }, email({ id: "c", attachments: ["one"] })] as unknown as Step[];
    expect(emailsWithFiles(half).map((e) => e.id)).toEqual(["c"]);
    expect([...attachedFiles(half)]).toEqual(["one"]);
    expect(emailsWithFiles(steps).map((e) => e.id)).toEqual(["a", "b"]);
    const files = [
      { key: "one", label: "Agreement" },
      { key: "two", label: "Form W-9" },
    ];
    expect(fileProblems({ steps, files }, new Map([["one", 1000]]))).toEqual(["Upload “Form W-9” first (Details, Files)."]);
    expect(fileProblems({ steps, files }, new Map([["one", 2_000_000], ["two", 1_000_000]]))).toEqual(["The email “Both” carries 2.9 MB of files; an email can carry 2.5 MB."]);
    expect(fileProblems({ steps, files }, new Map([["one", 1], ["two", 1]]))).toEqual([]);
  });

  it("says in a step's words that it carries files", () => {
    expect(describeStep(email({ attachments: ["a"] })).text).toBe("Email “Your documents”, with a file");
    expect(describeStep(email({ attachments: ["a", "b"] })).text).toBe("Email “Your documents”, with 2 files");
    expect(describeStep(email()).text).toBe("Email “Your documents”");
  });

  it("the library's documents automation has each plan's PDF, and starts Off", () => {
    const spec = LIBRARY.find((a) => a.key === "agent_documents")!;
    const d = spec.definition as Definition;
    expect(checkDefinition(d)).toMatchObject({ ok: true });
    expect(d.files).toEqual([
      { key: "park", label: "SPiRALNY Park Your License agreement and W-9" },
      { key: "referral", label: "SPiRALNY Referral Agent agreement and W-9" },
      { key: "ica", label: "SPiRALNY Independent Contractor Agreement, W-9 and onboarding form" },
    ]);
    // A sign-up, or one of the tags HighLevel's welcome workflow starts on ("spiralny agent" sends no welcome).
    expect(startsOf(d)).toEqual([
      { event: "form.submitted", match: { entryType: "complete", formKind: "signup" } },
      { event: "tag.added", match: { tag: WELCOME_TAGS } },
    ]);
    expect(WELCOME_TAGS).toEqual(["welcome new agent", "welcome new agent no licence", "referral agent", "park license", "successful licensing asociation"]);
    expect(describeTrigger(d)).toBe(
      "When someone finishes a sign-up form on spiralny.com, or when someone is tagged “welcome new agent”, “welcome new agent no licence”, “referral agent”, “park license” or “successful licensing asociation”",
    );
    // Only it starts more than one way: the others' definitions don't change.
    expect(LIBRARY.filter((a) => (a.definition as Definition).also).map((a) => a.key)).toEqual(["agent_documents"]);
    // A reply doesn't stop it (it may be a question); the team marks the documents received.
    expect(d.exits).toEqual(["removed", "opted_out"]);
    expect(d.oncePerPerson).toBe(true);
    // Every one of its emails sends their replies (the signed copies) to info@ and support@ both; no other automation's does.
    const replyTos: string[] = [];
    const bodies: string[] = [];
    const walk = (steps: Step[]) => {
      for (const s of steps) {
        if (s.type === "email") replyTos.push(`${s.id}:${(s.replyTo ?? []).join(",")}`);
        if (s.type === "email") bodies.push(s.body);
        if (s.type === "if") {
          walk(s.then);
          walk(s.else ?? []);
        }
      }
    };
    walk(d.steps);
    expect(replyTos).toHaveLength(9);
    expect(new Set(replyTos.map((r) => r.split(":")[1]))).toEqual(new Set(["info@spiralny.com,support@spiralny.com"]));
    expect(DOCUMENTS_BACK_TO).toEqual(["info@spiralny.com", "support@spiralny.com"]);
    // Each of its emails gives Spiral NY's number for questions (2026-12-16), and none the PDFs' footer number.
    expect(DOCUMENTS_PHONE).toBe("(917) 397-6356");
    expect(bodies.filter((b) => b.includes("call us at (917) 397-6356"))).toHaveLength(9);
    expect(bodies.join("\n")).not.toContain("212-381-0596");
    expect(JSON.stringify(LIBRARY.filter((a) => a.key !== "agent_documents").map((a) => a.definition))).not.toContain("replyTo");
    expect(emailsWithFiles(d.steps).map((e) => `${e.id}:${e.keys.join(",")}`)).toEqual([
      "first_park:park",
      "first_referral:referral",
      "first_ica:ica",
      "reminder_park:park",
      "reminder_referral:referral",
      "reminder_ica:ica",
      "last_park:park",
      "last_referral:referral",
      "last_ica:ica",
    ]);
  });
});

// ---------------------------------------------------------------------------------------------

describe("an automation's goal, and how its runs are grouped", () => {
  it("a goal is optional, and its words fall back to plain ones", () => {
    const base = { trigger: { event: "tag.added" }, steps: [email()] };
    expect(DefinitionSchema.parse(base).goal).toBeUndefined();
    const d = DefinitionSchema.parse({ ...base, goal: { tag: " Documents received " } });
    expect(d.goal).toEqual({ tag: "Documents received" });
    expect(goalWords(d.goal!)).toEqual({ reached: "Tagged “Documents received”", notReached: "Went through every step" });
    expect(definitionProblems({ ...base, goal: { tag: " " } })).toContain("Choose the tag that means it's done, or clear it (Details).");
    const docs = LIBRARY.find((a) => a.key === "agent_documents")!.definition as Definition;
    expect(goalWords(docs.goal!)).toEqual({ reached: "Sent the documents back", notReached: "Nothing back after 10 days" });
    // Only the documents automation has one: the others' definitions don't change.
    expect(LIBRARY.filter((a) => (a.definition as Definition).goal).map((a) => a.key)).toEqual(["agent_documents"]);
  });

  it("puts each run in one group, named in the automation's words", () => {
    expect(runGroup({ status: "active", reason: null })).toBe("active");
    expect(runGroup({ status: "done", reason: "Sent the documents back" })).toBe("reached");
    expect(runGroup({ status: "done", reason: null })).toBe("finished");
    expect(runGroup({ status: "exited", reason: "they opted out" })).toBe("stopped");
    expect(runGroup({ status: "canceled", reason: null })).toBe("stopped");
    expect(runGroup({ status: "failed", reason: "boom" })).toBe("failed");
    const goal = { tag: DOCUMENTS_RECEIVED, reached: "Sent the documents back", notReached: "Nothing back after 10 days" };
    expect(runGroupWords("reached", goal)).toBe("Sent the documents back");
    expect(runGroupWords("finished", goal)).toBe("Nothing back after 10 days");
    expect(runGroupWords("finished", null)).toBe("Finished");
    // What it did last skips its waits and checks.
    expect(
      lastAction([
        { kind: "sent", detail: "Emailed “Your SPiRALNY agreement and W-9”." },
        { kind: "waiting", detail: "Waiting until Friday, 10:00 AM." },
        { kind: "step", detail: "Checked: no." },
      ]),
    ).toBe("Emailed “Your SPiRALNY agreement and W-9”.");
    expect(lastAction([{ kind: "started", detail: "Started." }])).toBeNull();
  });

  it("a lead's history says how it ended", () => {
    const history = buildHistory({
      events: [{ id: "1", at: "2026-12-18T15:00:00Z", actor_id: null, actor_name: null, kind: "automation_ended", data: { automation: "Agreement and W-9 after a sign-up", status: "done", reason: "Sent the documents back" } }],
      forms: [],
      instantly: [],
      actorName: () => "Spiral OS",
      moment: () => "Dec 18",
    });
    expect(history.map((h) => h.text)).toEqual(["finished the automation “Agreement and W-9 after a sign-up” (Sent the documents back)"]);
  });
});

describe("more than one way in", () => {
  const base = { trigger: { event: "form.submitted", match: { formKind: "signup" } }, steps: [email()] };

  it("an automation can start a few ways; a meeting one only on its meeting", () => {
    const d = DefinitionSchema.parse({ ...base, also: [{ event: "tag.added", match: { tag: ["park license", "referral agent"] } }] });
    expect(startsOf(d)).toEqual([
      { event: "form.submitted", match: { formKind: "signup" } },
      { event: "tag.added", match: { tag: ["park license", "referral agent"] } },
    ]);
    expect(DefinitionSchema.parse(base).also).toBeUndefined();
    expect(DefinitionSchema.safeParse({ ...base, also: [{ event: "appointment.booked" }] }).success).toBe(false);
    expect(DefinitionSchema.safeParse({ trigger: { event: "appointment.booked" }, subjectKey: "appointmentId", steps: [email()], also: [{ event: "tag.added" }] }).success).toBe(false);
    expect(DefinitionSchema.safeParse({ ...base, also: Array.from({ length: MAX_ALSO + 1 }, () => ({ event: "tag.added" })) }).success).toBe(false);
    expect(definitionProblems({ ...base, also: [{ event: "appointment.booked" }] })).toContain("Another way in can't be a meeting: each meeting gets its own run (Details).");
    expect(definitionProblems({ trigger: { event: "appointment.booked" }, subjectKey: "appointmentId", steps: [email()], also: [{ event: "tag.added" }] })).toContain(
      "A meeting automation starts only on its meeting: remove the other ways in (Details).",
    );
    expect(definitionProblems({ ...base, also: [{}] })).toContain("Choose what each other way in is, or remove it (Details).");
    expect(definitionProblems({ ...base, also: [{ event: "tag.added", match: { tag: "park license" } }] })).toEqual([]);
  });

  it("says every way in, and an “only if” that holds whichever way it starts", () => {
    const d = DefinitionSchema.parse({ ...base, trigger: { ...base.trigger, when: { kindIs: "lead" } }, also: [{ event: "tag.added", match: { tag: "x" } }] });
    expect(describeTrigger(d)).toBe("When someone sends a sign-up form on spiralny.com, or when someone is tagged “x”, and either way only if they're a lead, not an agent");
    expect(describeTrigger(DefinitionSchema.parse({ ...base, also: [{ event: "tag.removed" }, { event: "lead.created" }] }))).toBe(
      "When someone sends a sign-up form on spiralny.com, or when a tag comes off, or when a new lead comes in",
    );
    expect(describeTrigger(DefinitionSchema.parse({ ...base, trigger: { ...base.trigger, when: { kindIs: "lead" } } }))).toBe(
      "When someone sends a sign-up form on spiralny.com, and they're a lead, not an agent",
    );
  });

  it("the tag that started it is checked however it's spelled, and read in words", () => {
    const c = { any: [{ planIs: ["Park Your License" as const] }, { contextIs: { key: "tag", equals: "successful licensing asociation" } }] };
    expect(describeCondition(c)).toBe("their plan is Park Your License or it started with the tag “successful licensing asociation”");
    const lead = { plan: null, tags: new Set<string>() } as unknown as LeadState;
    expect(evaluate(c, lead, { tag: " Successful  Licensing Association" })).toBe(true);
    expect(evaluate(c, lead, { tag: "park license" })).toBe(false);
    expect(evaluate(c, lead, {})).toBe(false);
    expect(evaluate(c, { ...lead, plan: "Park Your License" }, {})).toBe(true);
    // Other context keys stay as they were: any case, same words.
    expect(evaluate({ contextIs: { key: "formKind", equals: "signup" } }, lead, { formKind: "SignUp" })).toBe(true);
  });
});

describe("where replies go", () => {
  it("only to Spiral NY's own addresses, a few at most, each once, said in words", () => {
    expect(replyAddressProblem("Support@SpiralNY.com ")).toBeNull();
    expect(replyAddressProblem("gene@spiralnyrealestate.com")).toBeNull();
    expect(replyAddressProblem("someone@gmail.com")).toBe("Replies can only go to Spiral NY's own addresses (@spiralny.com), not someone@gmail.com.");
    expect(replyAddressProblem("support@spiralny.com.evil.io")).toBe("Replies can only go to Spiral NY's own addresses (@spiralny.com), not support@spiralny.com.evil.io.");
    expect(replyAddressProblem("support")).toBe("“support” isn't an email address.");
    const base = { trigger: { event: "tag.added" }, steps: [email({ replyTo: ["info@spiralny.com", "support@spiralny.com"] })] };
    expect((DefinitionSchema.parse(base).steps[0] as Extract<Step, { type: "email" }>).replyTo).toEqual(["info@spiralny.com", "support@spiralny.com"]);
    expect(DefinitionSchema.parse({ ...base, steps: [email({ replyTo: [" Support@SpiralNY.com"] })] }).steps[0]).toMatchObject({ replyTo: ["support@spiralny.com"] });
    expect(DefinitionSchema.safeParse({ ...base, steps: [email({ replyTo: ["someone@gmail.com"] })] }).success).toBe(false);
    expect(DefinitionSchema.safeParse({ ...base, steps: [email({ replyTo: ["info@spiralny.com", "info@spiralny.com"] })] }).success).toBe(false);
    expect(DefinitionSchema.safeParse({ ...base, steps: [email({ replyTo: [] })] }).success).toBe(false);
    expect(DefinitionSchema.safeParse({ ...base, steps: [email({ replyTo: ["a@spiralny.com", "b@spiralny.com", "c@spiralny.com", "d@spiralny.com"] })] }).success).toBe(false);
    expect(definitionProblems({ ...base, steps: [email({ replyTo: ["someone@gmail.com"] })] })).toEqual([
      "Step 1 (Email): Replies can only go to Spiral NY's own addresses (@spiralny.com), not someone@gmail.com.",
    ]);
    expect(definitionProblems(base)).toEqual([]);
  });

  it("the email says it in its Reply-To header, and a header can't be smuggled in", () => {
    const mime = buildMime({
      from: { name: "Spiral NY", address: "info@spiralny.com" },
      to: { address: "jane@example.com" },
      subject: "Hi",
      text: "Hi",
      html: "<p>Hi</p>",
      messageId: "<1@spiralny.com>",
      replyTo: [{ address: "info@spiralny.com" }, { address: "support@spiralny.com" }],
    });
    expect(mime).toContain("\r\nReply-To: info@spiralny.com, support@spiralny.com\r\n");
    expect(buildMime({ from: { address: "info@spiralny.com" }, to: { address: "jane@example.com" }, subject: "Hi", text: "", html: "", messageId: "<2@spiralny.com>" })).not.toContain("Reply-To");
    expect(() =>
      buildMime({ from: { address: "info@spiralny.com" }, to: { address: "jane@example.com" }, subject: "Hi", text: "", html: "", messageId: "<3@x>", replyTo: [{ address: "a@spiralny.com\r\nBcc: x@evil.io" }] }),
    ).toThrow(/Not an email address/);
  });
});

describe("the agreement and W-9, end to end", () => {
  let db: Db;
  let clock: Date;
  let deps: EngineDeps;
  let storage: Storage;
  let dir: string;
  const files: Record<string, Buffer> = {
    park: pdf("Park Your License agreement and W-9", 4000),
    referral: pdf("Referral Agent agreement and W-9", 5000),
    ica: pdf("Independent Contractor Agreement, W-9 and onboarding form", 6000),
  };

  const advance = (minutes: number) => {
    clock = new Date(clock.getTime() + minutes * 60_000);
  };
  const tickAll = async () => {
    for (let i = 0; i < 20; i++) {
      const e = await processEvents(deps);
      const r = await runDue(deps, { budgetMs: 0 });
      if (!e.processed && !r.claimed) return;
    }
  };
  /** Moves the clock on in 2-hour steps, running what's due at each, as the scheduler would. */
  const live = async (days: number) => {
    for (let h = 0; h < days * 24; h += 2) {
      advance(120);
      await tickAll();
    }
  };
  const person = async (plan: string | null, over: { assigned_to?: string } = {}) => {
    const [{ id }] = await db.query<{ id: string }>(
      "insert into spiral.people (full_name, email, origin, stage, plan, kind, assigned_to) values ('Jane Doe', $1, 'website', 'new', $2, 'lead', $3) returning id",
      [`jane${Math.random().toString(36).slice(2, 8)}@example.com`, plan, over.assigned_to ?? null],
    );
    return id;
  };
  /** Tags them the way the team or a Zap does (an import or a sync emits it with `starts: false`). */
  const tag = async (personId: string, name: string, o: { starts?: boolean } = {}) => {
    await db.query("insert into spiral.tags (name) values ($1) on conflict do nothing", [name]);
    await db.query("insert into spiral.person_tags (person_id, tag_id) select $1, id from spiral.tags where name = $2 on conflict do nothing", [personId, name]);
    await emit(db, { type: "tag.added", personId, data: { tag: name }, at: clock, starts: o.starts ?? true });
  };
  const signup = (personId: string, plan: string | null) =>
    emit(db, { type: "form.submitted", personId, data: { formName: "Sign up", formKind: "signup", entryType: "complete", plan }, at: clock });
  const sent = (personId: string) =>
    db.query<{ step: string; subject: string; files: string[] | null }>(
      `select m.automation_step as step, m.subject,
              (select array_agg(a.filename order by a.created_at) from spiral.message_attachments a where a.message_id = m.id) as files
         from spiral.messages m where m.person_id = $1 and m.automation_run_id is not null order by m.created_at, m.id`,
      [personId],
    );
  const runOf = async (personId: string) =>
    (await db.query<{ status: string; exit_reason: string | null }>("select r.status, r.exit_reason from spiral.automation_runs r where r.person_id = $1", [personId]))[0];
  const upload = (slot: string, bytes: Uint8Array, filename = `${slot}.pdf`, automationKey = "agent_documents") =>
    uploadAutomationFile(db, storage, { automationKey, slot, filename, bytes, actorId: ME });
  const uploadAll = async () => {
    for (const [slot, bytes] of Object.entries(files)) expect(await upload(slot, bytes)).toMatchObject({ ok: true });
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "spiral-docs-"));
    storage = localStorageAt(dir);
    db = await openPglite();
    await runMigrations(db, { local: true });
    await syncLibrary(db, LIBRARY);
    await writeSettings(db, ME, { ...DEFAULT_SETTINGS, modes: { email: "live", sms: "live" }, companyAddress: "575 Fifth Ave, Floor 14, New York, NY 10017" });
    await db.query("insert into spiral.profiles (user_id, email, full_name, role) values ($1, 'marcel@spiralny.com', 'Marcel Bellucci', 'owner')", [ME]);
    // A Tuesday, 2:00 PM in New York.
    clock = new Date(Math.max(Date.now(), Date.parse("2026-12-15T19:00:00Z")));
    deps = { db, timeZone: TZ, appUrl: "https://os.spiralny.com", encryptionKey: KEY, mailFrom: "info@spiralny.com", mailboxConnected: false, now: () => clock };
  });
  afterEach(async () => {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("an upload is checked by its bytes and its size, and a replaced file's bytes stay", async () => {
    expect(await upload("park", new Uint8Array())).toEqual({ ok: false, status: 400, error: "That file is empty." });
    expect(await upload("park", Buffer.from("<html>not a pdf</html>"), "agreement.pdf")).toEqual({ ok: false, status: 415, error: "Only PDF files can be attached." });
    expect(await upload("park", pdf("big", MAX_FILE_BYTES + 1))).toMatchObject({ ok: false, status: 413, error: expect.stringContaining("a file can be at most 2 MB") });
    expect(await upload("park", files.park, "x.pdf", "no_such_automation")).toMatchObject({ ok: false, status: 404 });

    const first = await upload("park", files.park, "C:\\fakepath\\Park Your License - Completed.pdf");
    expect(first).toMatchObject({ ok: true, file: { key: "park", filename: "Park Your License - Completed.pdf", sizeBytes: 4000, uploadedBy: "Marcel" } });
    const second = await upload("park", pdf("version 2", 4100), "Park v2");
    expect(second).toMatchObject({ ok: true, file: { key: "park", filename: "Park v2.pdf", sizeBytes: 4100 } });
    expect((await automationFiles(db, "agent_documents")).map((f) => f.filename)).toEqual(["Park v2.pdf"]);
    // Both copies are kept: an email already queued with the first still finds it.
    const kept = await db.query<{ storage_path: string }>("select storage_path from spiral.files order by created_at");
    expect(kept).toHaveLength(2);
    for (const f of kept) expect(await storage.get(f.storage_path)).not.toBeNull();
  });

  it("refuses a file that would make an email that carries it too large", async () => {
    // A custom automation whose one email carries two files.
    await db.query("insert into spiral.automations (key, name, description, source) values ('two_files', 'Two files', '', 'custom')");
    const d = {
      trigger: { event: "tag.added" },
      files: [
        { key: "a", label: "A" },
        { key: "b", label: "B" },
      ],
      steps: [email({ attachments: ["a", "b"] })],
    };
    expect(await saveDraft(db, "two_files", { name: "Two files", description: "", folder: null, definition: d }, ME)).toEqual({ ok: true });
    expect(await upload("a", pdf("a", 1_500_000), "a.pdf", "two_files")).toMatchObject({ ok: true });
    expect(await upload("b", pdf("b", 1_500_000), "b.pdf", "two_files")).toEqual({
      ok: false,
      status: 413,
      error: "With this file, the email “Your documents” would carry 2.9 MB of files; an email can carry 2.5 MB.",
    });
    expect(await upload("b", pdf("b", 900_000), "b.pdf", "two_files")).toMatchObject({ ok: true });
  });

  it("can't go to Test or On, or publish while live, until every file an email carries is uploaded", async () => {
    expect(await filesNeeded(db, "agent_documents")).toEqual([
      "Upload “SPiRALNY Park Your License agreement and W-9” first (Details, Files).",
      "Upload “SPiRALNY Referral Agent agreement and W-9” first (Details, Files).",
      "Upload “SPiRALNY Independent Contractor Agreement, W-9 and onboarding form” first (Details, Files).",
    ]);
    expect(await setMode(db, "agent_documents", "test", ME)).toMatchObject({ ok: false, error: expect.stringContaining("Upload “SPiRALNY Park Your License agreement and W-9” first") });
    await upload("park", files.park);
    await upload("referral", files.referral);
    expect(await setMode(db, "agent_documents", "on", ME)).toEqual({ ok: false, error: "Upload “SPiRALNY Independent Contractor Agreement, W-9 and onboarding form” first (Details, Files)." });
    await upload("ica", files.ica);
    expect(await setMode(db, "agent_documents", "on", ME)).toEqual({ ok: true, canceled: 0 });
    // Off always works.
    expect(await setMode(db, "agent_documents", "off", ME)).toEqual({ ok: true, canceled: 0 });

    // Live, a new version can't carry a file that isn't there yet; Off, it can (it's uploaded before Test or On).
    await setMode(db, "agent_documents", "on", ME);
    const spec = LIBRARY.find((a) => a.key === "agent_documents")!.definition as Definition;
    const withExtra = { ...spec, files: [...spec.files!, { key: "handbook", label: "Agent handbook" }], steps: [...spec.steps, email({ id: "handbook_email", attachments: ["handbook"] })] };
    await saveDraft(db, "agent_documents", { name: "Agreement and W-9 after a sign-up", description: "", folder: "Sign-ups", definition: withExtra }, ME);
    expect(await publishDraft(db, "agent_documents", ME)).toEqual({ ok: false, error: "Upload “Agent handbook” first (Details, Files)." });
    await setMode(db, "agent_documents", "off", ME);
    expect(await publishDraft(db, "agent_documents", ME)).toMatchObject({ ok: true, version: 2 });
  });

  it("sends each plan its own PDF, reminds at 3 and 7 days with it again, and gives the team a task at 10 days", async () => {
    await uploadAll();
    await setMode(db, "agent_documents", "on", ME);
    clock = new Date(Math.max(clock.getTime(), Date.now()));
    const park = await person("Park Your License");
    const referral = await person("Referral");
    const commission = await person("90%", { assigned_to: GENE });
    const unknown = await person(null);
    for (const [p, plan] of [
      [park, "Park Your License"],
      [referral, "Referral"],
      [commission, "90%"],
      [unknown, null],
    ] as const)
      await signup(p, plan);
    await tickAll();
    // Nothing at once: the welcome email goes first.
    expect(await sent(park)).toEqual([]);
    advance(15);
    await tickAll();
    expect(await sent(park)).toEqual([{ step: "first_park", subject: "Your SPiRALNY agreement and W-9", files: ["SPiRALNY Park Your License agreement and W-9.pdf"] }]);
    expect(await sent(referral)).toEqual([{ step: "first_referral", subject: "Your SPiRALNY agreement and W-9", files: ["SPiRALNY Referral Agent agreement and W-9.pdf"] }]);
    expect(await sent(commission)).toEqual([
      { step: "first_ica", subject: "Your SPiRALNY agreement and W-9", files: ["SPiRALNY Independent Contractor Agreement, W-9 and onboarding form.pdf"] },
    ]);
    // A plan nobody knows gets the agreement for 100% and 90%, as the welcome email does.
    expect((await sent(unknown)).map((m) => m.step)).toEqual(["first_ica"]);
    const [words] = await db.query<{ body_text: string }>("select body_text from spiral.messages where person_id = $1", [park]);
    expect(words.body_text).toContain("• Your Park Your License agreement\n• Form W-9");
    // The number Spiral NY gave for the emails (Agent Support's), never the PDFs' footer number.
    expect(words.body_text).toContain("Questions? Just reply to this email or call us at (917) 397-6356.");
    expect(words.body_text).not.toContain("212-381-0596");
    const [ica] = await db.query<{ body_text: string }>("select body_text from spiral.messages where person_id = $1", [commission]);
    expect(ica.body_text).toContain("• Your Independent Contractor Agreement\n• Form W-9\n• The onboarding form");

    // The team has Park Your License's back on day 2.
    await live(2);
    await db.query("insert into spiral.person_tags (person_id, tag_id) select $1, id from spiral.tags where name = $2", [park, DOCUMENTS_RECEIVED]);
    await live(2);
    expect((await sent(park)).map((m) => m.step)).toEqual(["first_park"]);
    expect(await runOf(park)).toMatchObject({ status: "done" });
    expect((await sent(commission)).map((m) => m.step)).toEqual(["first_ica", "reminder_ica"]);
    const [reminder] = await sent(commission).then((m) => m.slice(1));
    expect(reminder).toEqual({ step: "reminder_ica", subject: "Reminder: your SPiRALNY agreement and W-9", files: ["SPiRALNY Independent Contractor Agreement, W-9 and onboarding form.pdf"] });
    // At 10 AM their time, not the minute of the sign-up.
    const [{ at }] = await db.query<{ at: string }>(
      "select to_char(send_after at time zone 'America/New_York', 'HH24') as at from spiral.messages where person_id = $1 and automation_step = 'reminder_ica'",
      [commission],
    );
    expect(Number(at)).toBeGreaterThanOrEqual(10);
    expect(Number(at)).toBeLessThan(12);

    await live(7);
    expect((await sent(commission)).map((m) => m.step)).toEqual(["first_ica", "reminder_ica", "last_ica"]);
    expect((await sent(commission))[2]).toMatchObject({ subject: "Last reminder: your SPiRALNY agreement and W-9", files: ["SPiRALNY Independent Contractor Agreement, W-9 and onboarding form.pdf"] });
    expect((await sent(referral)).map((m) => m.step)).toEqual(["first_referral", "reminder_referral", "last_referral"]);
    // No more emails after the last reminder: a task for whoever has the lead, due that day.
    const tasks = await db.query<{ title: string; assigned_to: string | null; due_on: string | null }>(
      "select title, assigned_to, due_on::text from spiral.lead_tasks where person_id = $1",
      [commission],
    );
    expect(tasks).toEqual([{ title: "Agreement and W-9 not back after 10 days: follow up", assigned_to: GENE, due_on: expect.any(String) }]);
    expect(await runOf(commission)).toMatchObject({ status: "done" });
    expect(await db.query("select count(*)::int as n from spiral.lead_tasks where person_id = $1", [park])).toEqual([{ n: 0 }]);
  });

  it("ends the moment they're tagged “Documents received”, and sorts everyone by it", async () => {
    await uploadAll();
    await setMode(db, "agent_documents", "on", ME);
    clock = new Date(Math.max(clock.getTime(), Date.now()));
    const back = await person("Referral");
    const nobody = await person("90%");
    const marcels = await person("100%", { assigned_to: ME });
    for (const p of [back, nobody, marcels]) await signup(p, null);
    await tickAll();
    advance(15);
    await tickAll();
    await live(1);

    // Tagged by the team (spelled their own way): the run ends at once, not at its next step.
    await db.query("insert into spiral.person_tags (person_id, tag_id) select $1, id from spiral.tags where name = $2", [back, DOCUMENTS_RECEIVED]);
    await emit(db, { type: "tag.added", personId: back, data: { tag: "documents  RECEIVED" }, at: clock });
    await processEvents(deps);
    expect(await runOf(back)).toEqual({ status: "done", exit_reason: "Sent the documents back" });
    const [ended] = await db.query<{ detail: string }>(
      "select l.detail from spiral.automation_run_log l join spiral.automation_runs r on r.id = l.run_id where r.person_id = $1 order by l.id desc limit 1",
      [back],
    );
    expect(ended.detail).toBe("Done: they were tagged “Documents received”.");
    const [{ data }] = await db.query<{ data: Record<string, unknown> }>("select data from spiral.lead_events where person_id = $1 and kind = 'automation_ended'", [back]);
    expect(data).toMatchObject({ status: "done", reason: "Sent the documents back" });
    expect(await runTotals(db, "agent_documents")).toEqual({ all: 3, active: 2, reached: 1, finished: 0, stopped: 0, failed: 0 });

    await live(10);
    expect((await sent(back)).map((m) => m.step)).toEqual(["first_referral"]);
    expect(await runOf(nobody)).toEqual({ status: "done", exit_reason: null });
    expect(await runTotals(db, "agent_documents")).toEqual({ all: 3, active: 0, reached: 1, finished: 2, stopped: 0, failed: 0 });

    // One group at a time, newest first, each with what it did last (the task says whose it is).
    const reached = await automationRuns(db, "agent_documents", { filter: "reached" });
    expect(reached.map((r) => r.personId)).toEqual([back]);
    const finished = labelRuns(await automationRuns(db, "agent_documents", { filter: "finished" }), TZ, clock);
    expect(finished.map((r) => r.personId).sort()).toEqual([nobody, marcels].sort());
    const last = new Map(finished.map((r) => [r.personId, r.last]));
    expect(last.get(marcels)).toBe("Added the task “Agreement and W-9 not back after 10 days: follow up” for Marcel.");
    expect(last.get(nobody)).toBe("Added the task “Agreement and W-9 not back after 10 days: follow up” (nobody is assigned to them, so it's for anyone).");
    expect(labelRuns(reached, TZ, clock)[0].last).toBe("Emailed “Your SPiRALNY agreement and W-9” with “SPiRALNY Referral Agent agreement and W-9.pdf”.");
    // Paged: one at a time from an offset.
    const page = await automationRuns(db, "agent_documents", { limit: 1, offset: 1 });
    expect(page).toHaveLength(1);
    expect(await automationRuns(db, "agent_documents", { filter: "failed" })).toEqual([]);
  });

  it("their reply to info@ and support@ lands once on their page with the signed PDFs, and “Mark Documents received” ends it", async () => {
    await uploadAll();
    await setMode(db, "agent_documents", "on", ME);
    clock = new Date(Math.max(clock.getTime(), Date.now()));
    const jane = await person("Park Your License");
    const [{ email: address }] = await db.query<{ email: string }>("select email from spiral.people where id = $1", [jane]);
    await signup(jane, null);
    await tickAll();
    advance(15);
    await tickAll();
    const [first] = await db.query<{ rfc_message_id: string; reply_to: string[] }>(
      "select rfc_message_id, reply_to from spiral.messages where person_id = $1 and automation_step = 'first_park'",
      [jane],
    );
    expect(first.reply_to).toEqual(DOCUMENTS_BACK_TO);

    // They press Reply: their email goes to both addresses, with the signed copies. info@ gets it
    // twice when support@ passes its mail on to info@ (a group info@ is in): Gmail can keep both.
    const b64 = (x: string) => Buffer.from(x).toString("base64url");
    const copy = (id: string): GmailFullMessage =>
      ({
        id,
        threadId: `thread-${id}`,
        labelIds: ["INBOX", "UNREAD"],
        internalDate: String(clock.getTime()),
        payload: {
          mimeType: "multipart/mixed",
          headers: [
            { name: "From", value: `Jane Doe <${address}>` },
            { name: "To", value: "info@spiralny.com, support@spiralny.com" },
            { name: "Subject", value: "Re: Your SPiRALNY agreement and W-9" },
            { name: "Message-ID", value: "<signed-copies@example.com>" },
            { name: "In-Reply-To", value: first.rfc_message_id ?? "" },
          ],
          parts: [
            { mimeType: "text/plain", body: { data: b64("Signed copies attached. Thanks!") } },
            { mimeType: "application/pdf", filename: "Agreement signed.pdf", body: { attachmentId: `${id}-a`, size: 52_000 } },
            { mimeType: "application/pdf", filename: "W-9 signed.pdf", body: { attachmentId: `${id}-b`, size: 48_000 } },
          ],
        },
      }) as never;
    let inbox: string[] = [];
    const mailbox = {
      profile: async () => ({ emailAddress: "info@spiralny.com", historyId: "200" }),
      messagesAddedSince: async () => {
        const ids = inbox;
        inbox = [];
        return { ids, historyId: "200" };
      },
      search: async () => [],
      metadata: async (id: string) => copy(id),
      full: async (id: string) => copy(id),
      attachment: async () => Buffer.alloc(0),
      send: async () => {
        throw new Error("not used");
      },
    } as unknown as Mailbox;
    await writeMarker(db, "gmail_history_id", "100");
    await writeMarker(db, "gmail_import_at", clock.toISOString());
    const read = () => importMail({ db, mailbox, mailAddress: "info@spiralny.com" });
    inbox = ["g-direct"];
    expect(await read()).toMatchObject({ status: "ok", stored: 1 });
    inbox = ["g-via-support"];
    expect(await read()).toMatchObject({ status: "ok", stored: 0 });

    // On their page once, unread, with both PDFs as Gmail's pointers (no copy kept in Spiral OS).
    const theirs = await db.query<{ id: string; read_at: Date | null; subject: string }>(
      "select id, read_at, subject from spiral.messages where person_id = $1 and direction = 'in'",
      [jane],
    );
    expect(theirs).toEqual([{ id: expect.any(String), read_at: null, subject: "Re: Your SPiRALNY agreement and W-9" }]);
    expect(
      await db.query("select filename, size_bytes, storage_path, provider_ref from spiral.message_attachments where message_id = $1 order by filename", [theirs[0].id]),
    ).toEqual([
      { filename: "Agreement signed.pdf", size_bytes: 52_000, storage_path: null, provider_ref: "g-direct-a" },
      { filename: "W-9 signed.pdf", size_bytes: 48_000, storage_path: null, provider_ref: "g-direct-b" },
    ]);
    const [{ n: received }] = await db.query<{ n: number }>(
      "select count(*)::int as n from spiral.automation_events where person_id = $1 and type = 'message.received'",
      [jane],
    );
    expect(received).toBe(1);

    // A reply doesn't stop it (it may be a question): the team marks it, from the run on their page.
    await processEvents(deps);
    expect(await runOf(jane)).toMatchObject({ status: "active" });
    expect((await personRuns(db, jane)).active.map((r) => r.goal)).toEqual([{ tag: DOCUMENTS_RECEIVED, met: false }]);
    expect(await addTag(db, GENE, { id: jane, name: DOCUMENTS_RECEIVED })).toMatchObject({ ok: true, changed: true });
    // Until the next tick ends it, the page says it's ending, and every step checks the tag first.
    expect((await personRuns(db, jane)).active.map((r) => r.goal)).toEqual([{ tag: DOCUMENTS_RECEIVED, met: true }]);
    await processEvents(deps);
    expect(await runOf(jane)).toEqual({ status: "done", exit_reason: "Sent the documents back" });
    await live(10);
    expect((await sent(jane)).map((m) => m.step)).toEqual(["first_park"]);
    // One tag: the library made it, so the button and the tag picker use the same one.
    expect(await db.query("select name from spiral.tags where lower(name) like 'documents%'")).toEqual([{ name: DOCUMENTS_RECEIVED }]);
  });

  it("stops when they opt out, and never sends twice for a second sign-up", async () => {
    await uploadAll();
    await setMode(db, "agent_documents", "on", ME);
    clock = new Date(Math.max(clock.getTime(), Date.now()));
    const p = await person("100%");
    await signup(p, "100%");
    await tickAll();
    advance(15);
    await tickAll();
    const [{ email: address }] = await db.query<{ email: string }>("select email from spiral.people where id = $1", [p]);
    advance(60);
    await db.transaction((tx) => suppress(tx, { channel: "email", address, reason: "unsubscribed", personId: p }));
    // On the test's clock (it runs ahead of the database's own).
    await db.query("update spiral.suppressions set created_at = $1", [clock]);
    await db.query("update spiral.automation_events set at = $1 where type = 'opted_out'", [clock]);
    await tickAll();
    await live(11);
    expect((await sent(p)).map((m) => m.step)).toEqual(["first_ica"]);
    expect(await runOf(p)).toMatchObject({ status: "exited" });
    await signup(p, "100%");
    await live(1);
    expect(await db.query("select count(*)::int as n from spiral.automation_runs where person_id = $1", [p])).toEqual([{ n: 1 }]);
  });

  it("a welcome tag starts it too, once, and the tag picks the packet when no plan is on file", async () => {
    await uploadAll();
    await setMode(db, "agent_documents", "on", ME);
    clock = new Date(Math.max(clock.getTime(), Date.now()));
    const parked = await person(null);
    const referred = await person(null);
    const associated = await person("Referral");
    const noLicense = await person(null);
    const signedUp = await person("100%");
    const oldTag = await person("100%");
    const agent = await person(null);
    const imported = await person(null);
    // An old tag on someone who then signs up for 100%: only the tag that starts it counts, never an old one.
    await db.query("insert into spiral.tags (name) values ('park license') on conflict do nothing");
    await db.query("insert into spiral.person_tags (person_id, tag_id) select $1, id from spiral.tags where name = 'park license'", [oldTag]);
    await tag(parked, "Park License");
    await tag(referred, "referral agent");
    await tag(associated, "Successful Licensing Association"); // the usual spelling (HighLevel's is "asociation")
    await tag(noLicense, "welcome new agent no license");
    await signup(signedUp, "100%");
    await tag(signedUp, "welcome new agent"); // the Stripe Zap's tag for the same sign-up
    await signup(oldTag, "100%");
    await tag(agent, "spiralny agent"); // no welcome, so no documents
    await tag(imported, "park license", { starts: false }); // an import or a sync never starts it
    await tickAll();
    expect(await sent(parked)).toEqual([]);
    advance(15);
    await tickAll();
    const steps = async (p: string) => (await sent(p)).map((m) => m.step);
    expect(await steps(parked)).toEqual(["first_park"]);
    expect(await steps(referred)).toEqual(["first_referral"]);
    expect(await steps(associated)).toEqual(["first_referral"]); // their plan on file
    expect(await steps(noLicense)).toEqual(["first_ica"]);
    expect(await steps(signedUp)).toEqual(["first_ica"]);
    expect(await steps(oldTag)).toEqual(["first_ica"]);
    expect(await steps(agent)).toEqual([]);
    expect(await steps(imported)).toEqual([]);
    const runs = await db.query<{ person_id: string; n: number }>("select person_id, count(*)::int as n from spiral.automation_runs group by person_id");
    expect(Object.fromEntries(runs.map((r) => [r.person_id, r.n]))).toEqual({ [parked]: 1, [referred]: 1, [associated]: 1, [noLicense]: 1, [signedUp]: 1, [oldTag]: 1 });
    // The reminder carries the same packet: the tag that started it stays with the run.
    await live(4);
    expect(await steps(parked)).toEqual(["first_park", "reminder_park"]);
    // Tagged again later: once per person, ever.
    await tag(parked, "welcome new agent");
    await live(1);
    expect(await db.query("select count(*)::int as n from spiral.automation_runs where person_id = $1", [parked])).toEqual([{ n: 1 }]);

    // The tag picker and Settings → Tags say what each welcome tag starts (any spelling).
    const starts = await automationsByTag(db);
    expect(starts.get("park licence").map((a) => a.key)).toEqual(["agent_documents"]);
    expect(starts.get("Successful Licensing Association").map((a) => a.key)).toEqual(["agent_documents", "licensing_association_welcome"]);
    expect(starts.get("spiralny agent").map((a) => a.key)).toEqual([]);
    expect(starts.get("100% benefits").map((a) => a.key)).toEqual(["benefits_100"]);
  });

  it("what started it picks the packet: a plan's own tag over an older plan on file, a sign-up by its plan", async () => {
    await uploadAll();
    await setMode(db, "agent_documents", "on", ME);
    clock = new Date(Math.max(clock.getTime(), Date.now()));
    const cases: [string, string | null, (id: string) => Promise<unknown>, string][] = [
      ["Referral on file, tagged park license", "Referral", (id) => tag(id, "park license"), "first_park"],
      ["Park on file, tagged referral agent", "Park Your License", (id) => tag(id, "referral agent"), "first_referral"],
      ["100% on file, tagged referral agent", "100%", (id) => tag(id, "referral agent"), "first_referral"],
      ["Park on file, tagged welcome new agent (the 90% and 100% plans)", "Park Your License", (id) => tag(id, "welcome new agent"), "first_ica"],
      ["Referral on file, tagged welcome new agent no licence", "Referral", (id) => tag(id, "Welcome New Agent No License"), "first_ica"],
      ["Park on file, licensing association: the plan on file", "Park Your License", (id) => tag(id, "successful licensing asociation"), "first_park"],
      ["nothing on file, licensing association", null, (id) => tag(id, "successful licensing asociation"), "first_ica"],
      ["100% on file, signs up for Referral: the sign-up's plan", "100%", (id) => signup(id, "Referral"), "first_referral"],
    ];
    const ids: string[] = [];
    for (const [, plan, start] of cases) {
      const id = await person(plan);
      ids.push(id);
      await start(id);
    }
    await tickAll();
    advance(15);
    await tickAll();
    const got = await Promise.all(ids.map(async (id) => (await sent(id)).map((m) => m.step)));
    expect(cases.map(([name], i) => `${name}: ${got[i].join(",")}`)).toEqual(cases.map(([name, , , want]) => `${name}: ${want}`));
    // In words, as the builder shows the step.
    const ifStep = (LIBRARY.find((s) => s.key === "agent_documents")!.definition as Definition).steps[1] as { when: Condition };
    expect(describeCondition(ifStep.when)).toBe(
      "it started with the tag “park license”, or both their plan is Park Your License and it didn't start with the tag “referral agent”, “welcome new agent” or “welcome new agent no licence”",
    );
  });

  it("Test mode says which files it would send, and sends nothing", async () => {
    await uploadAll();
    await setMode(db, "agent_documents", "test", ME);
    clock = new Date(Math.max(clock.getTime(), Date.now()));
    const p = await person("Park Your License");
    await signup(p, "Park Your License");
    await tickAll();
    advance(15);
    await tickAll();
    expect(await sent(p)).toEqual([]);
    const log = await db.query<{ detail: string }>(
      "select l.detail from spiral.automation_run_log l join spiral.automation_runs r on r.id = l.run_id where r.person_id = $1 and l.kind = 'would_send'",
      [p],
    );
    expect(log).toEqual([{ detail: "Would email “Your SPiRALNY agreement and W-9” with “SPiRALNY Park Your License agreement and W-9.pdf”." }]);
  });

  it("a file that's gone by the time it's due fails the step in words, and nothing goes without it", async () => {
    await uploadAll();
    await setMode(db, "agent_documents", "on", ME);
    clock = new Date(Math.max(clock.getTime(), Date.now()));
    const p = await person("Referral");
    await signup(p, "Referral");
    await tickAll();
    await db.query("delete from spiral.automation_files where key = 'referral'");
    advance(15);
    await tickAll();
    expect(await sent(p)).toEqual([]);
    const [failed] = await db.query<{ detail: string }>(
      "select l.detail from spiral.automation_run_log l join spiral.automation_runs r on r.id = l.run_id where r.person_id = $1 and l.kind = 'failed'",
      [p],
    );
    expect(failed.detail).toContain("The file “SPiRALNY Referral Agent agreement and W-9” hasn't been uploaded");
  });

  it("the outbox hands Gmail the exact bytes, under the name the team gave them", async () => {
    await uploadAll();
    await setMode(db, "agent_documents", "on", ME);
    clock = new Date(Math.max(clock.getTime(), Date.now()));
    const p = await person("Park Your License");
    await signup(p, "Park Your License");
    await tickAll();
    advance(15);
    await tickAll();
    const out: OutgoingEmail[] = [];
    const gmail: EmailProvider = {
      address: "info@spiralny.com",
      async send(m) {
        out.push(m);
        return { providerId: "gm1", threadKey: "th1" };
      },
      async findSent() {
        return null;
      },
    };
    const summary = await dispatch({
      db,
      providers: { email: gmail, sms: null },
      ceiling: { email: "live", sms: "live" },
      timeZone: TZ,
      now: () => clock,
      appUrl: "https://os.spiralny.com",
      encryptionKey: KEY,
      readFile: async (path) => {
        const b = await storage.get(path);
        return b ? Buffer.from(b) : null;
      },
    });
    expect(summary.sent).toBe(1);
    expect(out[0].subject).toBe("Your SPiRALNY agreement and W-9");
    expect(out[0].attachments).toEqual([{ filename: "SPiRALNY Park Your License agreement and W-9.pdf", contentType: "application/pdf", content: files.park }]);
    // Their reply, with the signed copies, goes to info@ and support@ both (Spiral NY keeps a record of every contract).
    expect(out[0].replyTo).toEqual([{ address: "info@spiralny.com" }, { address: "support@spiralny.com" }]);
    expect(buildMime({ ...out[0], messageId: out[0].rfcMessageId })).toContain("\r\nReply-To: info@spiralny.com, support@spiralny.com\r\n");
    expect(out[0].text).toContain("reply to this email with the signed copies attached: your reply goes to info@spiralny.com and support@spiralny.com.");
    // Automated: the postal address and an unsubscribe link, and it never counts as the team's contact.
    expect(out[0].listUnsubscribe).not.toBeNull();
    expect(await db.query("select first_contacted_at from spiral.people where id = $1", [p])).toEqual([{ first_contacted_at: null }]);
  });

  it("Try it lists each email's files, and says when one isn't uploaded", async () => {
    await upload("park", files.park);
    const p = await person("Park Your License");
    const d = LIBRARY.find((a) => a.key === "agent_documents")!.definition as Definition;
    const run = await dryRun(db, d, p, { now: clock, timeZone: TZ, appUrl: "https://os.spiralny.com", uploaded: new Set(["park"]) });
    if (!run.ok) throw new Error(run.error);
    const emails = run.steps.filter((s) => s.kind === "send");
    expect(emails).toHaveLength(3);
    expect(emails[0].preview?.files).toEqual([{ name: "SPiRALNY Park Your License agreement and W-9.pdf", missing: false }]);
    expect(emails[0].text).toMatch(/^Emails jane\w+@example\.com; their replies go to info@spiralny\.com and support@spiralny\.com$/);
    expect(run.notes).toEqual([]);
    const other = await person("Referral");
    const missing = await dryRun(db, d, other, { now: clock, timeZone: TZ, appUrl: null, uploaded: new Set(["park"]) });
    if (!missing.ok) throw new Error(missing.error);
    expect(missing.notes).toEqual(["“SPiRALNY Referral Agent agreement and W-9.pdf” isn't uploaded yet, so an email that carries it couldn't go: upload it in Details, Files."]);
    expect(run.goal).toBe("It's done when they're tagged “Documents received”.");
    expect(run.steps.at(-1)?.text).toBe("Finished: nothing back after 10 days.");
    // Someone the team already has the documents from: done at once, nothing sent.
    await db.query("insert into spiral.person_tags (person_id, tag_id) select $1, id from spiral.tags where name = $2", [p, DOCUMENTS_RECEIVED]);
    const done = await dryRun(db, d, p, { now: clock, timeZone: TZ, appUrl: null, uploaded: new Set(["park"]) });
    if (!done.ok) throw new Error(done.error);
    expect(done.steps.map((s) => s.text)).toEqual(["Done: they're tagged “Documents received” (Sent the documents back)."]);
  });
});
