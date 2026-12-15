/**
 * What stops an automation from being published, in words a person can act on ("Step 3 (Email):
 * the subject is empty"), the same in the builder (as it's edited) and on the server (when it's
 * published). Client-safe. The schema's own check runs last and catches anything else.
 */
import { unusableFields } from "./compose";
import { DefinitionSchema, FILE_LIMITS, isMeetingEvent, MAX_ALSO, replyAddressProblem, REPLY_TO_MAX, type Definition, type Step } from "./definition";

const TYPE_WORDS: Record<Step["type"], string> = {
  email: "Email",
  text: "Text",
  alert: "Team alert",
  wait: "Wait",
  before_appointment: "Wait for the meeting",
  if: "If / otherwise",
  add_tag: "Add a tag",
  remove_tag: "Take off a tag",
  stage: "Move stage",
  task: "Add a task",
  end: "Stop",
};
export const stepTypeWords = (t: Step["type"]) => TYPE_WORDS[t];

const blank = (v: unknown) => typeof v !== "string" || !v.trim();

/** Problems in the order a person reads the flow; empty when it can be published. */
export function definitionProblems(input: unknown): string[] {
  const d = input as Partial<Definition> | null;
  if (!d || typeof d !== "object") return ["The automation is empty."];
  const out: string[] = [];
  if (!d.trigger?.event) out.push("Choose what starts it.");
  const also = Array.isArray(d.also) ? d.also : [];
  if (also.some((s) => !s?.event)) out.push("Choose what each other way in is, or remove it (Details).");
  if (also.length && d.trigger?.event && isMeetingEvent(d.trigger.event)) out.push("A meeting automation starts only on its meeting: remove the other ways in (Details).");
  if (also.some((s) => s?.event && isMeetingEvent(s.event))) out.push("Another way in can't be a meeting: each meeting gets its own run (Details).");
  if (also.length > MAX_ALSO) out.push(`An automation can start at most ${MAX_ALSO + 1} ways (Details).`);
  if (!Array.isArray(d.steps) || d.steps.length === 0) out.push("Add at least one step.");
  const files = Array.isArray(d.files) ? d.files : [];
  const fileKeys = new Set(files.map((f) => f.key));
  files.forEach((f, i) => {
    if (blank(f.label)) out.push(`File ${i + 1} has no name (Details, Files).`);
  });
  if (files.length > FILE_LIMITS.perAutomation) out.push(`An automation can have at most ${FILE_LIMITS.perAutomation} files (Details, Files).`);
  if (d.goal && blank(d.goal.tag)) out.push("Choose the tag that means it's done, or clear it (Details).");
  const seen = new Set<string>();
  let n = 0;
  const walk = (steps: Step[] | undefined, where: string) => {
    for (const s of steps ?? []) {
      n++;
      const at = `Step ${n} (${TYPE_WORDS[s.type] ?? s.type}${where})`;
      if (seen.has(s.id)) out.push(`${at}: two steps share the name “${s.id}”.`);
      seen.add(s.id);
      switch (s.type) {
        case "email":
          if (blank(s.subject)) out.push(`${at}: the subject is empty.`);
          if (blank(s.body)) out.push(`${at}: the email is empty.`);
          if (s.attachments?.some((k) => !fileKeys.has(k))) out.push(`${at}: it carries a file that was removed from Files.`);
          if ((s.attachments?.length ?? 0) > FILE_LIMITS.perEmail) out.push(`${at}: an email can carry at most ${FILE_LIMITS.perEmail} files.`);
          if (Array.isArray(s.replyTo)) {
            for (const a of s.replyTo) {
              const problem = typeof a === "string" ? replyAddressProblem(a) : "an address is missing.";
              if (problem) out.push(`${at}: ${problem}`);
            }
            if (s.replyTo.length > REPLY_TO_MAX) out.push(`${at}: replies can go to at most ${REPLY_TO_MAX} addresses.`);
            if (new Set(s.replyTo.map((a) => String(a).trim().toLowerCase())).size !== s.replyTo.length) out.push(`${at}: an address for replies is there twice.`);
          }
          break;
        case "text":
          if (blank(s.body)) out.push(`${at}: the text is empty.`);
          else if (s.body.length > 1600) out.push(`${at}: a text can be at most 1,600 characters.`);
          break;
        case "alert":
          if (blank(s.text)) out.push(`${at}: the alert is empty.`);
          break;
        case "wait":
          if (!s.minutes && !s.hours && !s.days && !s.at) out.push(`${at}: say how long to wait, or until what time.`);
          break;
        case "before_appointment":
          if (d.subjectKey !== "appointmentId") out.push(`${at}: only an automation started by a meeting can wait for one.`);
          break;
        case "add_tag":
        case "remove_tag":
          if (blank(s.tag)) out.push(`${at}: choose the tag.`);
          break;
        case "task":
          if (blank(s.title)) out.push(`${at}: the task needs a title.`);
          break;
        case "if":
          if (!s.when) out.push(`${at}: add a check, so it knows who takes “Yes”.`);
          if (!s.then?.length && !s.else?.length) out.push(`${at}: add a step under “Yes” or “Otherwise”.`);
          walk(s.then, `, under “Yes”`);
          walk(s.else, `, under “Otherwise”`);
          break;
      }
      for (const t of s.type === "email" ? [s.subject, s.body] : s.type === "text" ? [s.body] : s.type === "alert" ? [s.text] : []) {
        if (typeof t !== "string") continue;
        const bad = unusableFields(t);
        if (bad.length) out.push(`${at}: ${bad.map((b) => `{{${b}}}`).join(", ")} can't be filled by an automation.`);
        if (/\{\{\s*appointment_/i.test(t) && d.subjectKey !== "appointmentId") out.push(`${at}: meeting details only work when a meeting starts the automation.`);
        if (/\{\{\s*form_(name|page)/i.test(t) && d.trigger?.event !== "form.submitted") out.push(`${at}: the form's name and page only work when a form starts the automation.`);
      }
    }
  };
  walk(d.steps, "");
  if (out.length) return [...new Set(out)];
  const parsed = DefinitionSchema.safeParse(d);
  return parsed.success ? [] : [`Something isn't right: ${parsed.error.issues[0]?.message ?? "check each step"}.`];
}
