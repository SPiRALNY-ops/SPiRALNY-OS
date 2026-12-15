/**
 * A test run: what an automation would do for one lead, starting now, without sending or changing
 * anything. It walks the steps the way the runner does (waits keep New York's clock, checks use the
 * lead as they are now, texts wait for the morning in quiet hours), fills each email and text with
 * the lead's own details, and says plainly where it would stop. Tags and stages it would change
 * are changed only in this walk, so later checks see them.
 */
import type { Db } from "@/lib/db/types";
import { quietUntil } from "@/lib/messaging/gate";
import { theirZones } from "@/lib/messaging/phone-zones";
import { readSettings } from "@/lib/messaging/settings";
import { formatPhone } from "@/lib/leads/format";
import { cantText, toE164 } from "@/lib/phone";
import { addWallDays, zonedInstant, wallTime } from "@/lib/time";
import { attachmentName } from "./attachments";
import { automationValues, composeEmail, composeText, fill } from "./compose";
import { compile, goalWords, type Definition } from "./definition";
import { describeCondition, describeExits, describeStep, describeTrigger } from "./describe";
import { duration, waitUntil } from "./engine";
import { evaluate, goalReached, leadState, type RunContext } from "./state";

type Tx = Pick<Db, "query">;

const andList = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));

export type DryStep = {
  /** When it would happen (ISO), or null for checks that take no time. */
  at: string | null;
  kind: "send" | "wait" | "check" | "change" | "skip" | "stop";
  text: string;
  preview?: { subject?: string; body: string; files?: { name: string; missing: boolean }[] };
};
export type DryRun = { ok: true; lead: string; trigger: string; exits: string[]; goal: string | null; notes: string[]; steps: DryStep[] } | { ok: false; error: string };


export async function dryRun(
  db: Tx,
  d: Definition,
  personId: string,
  o: { now: Date; timeZone: string; appUrl: string | null; /** Keys of the files uploaded for it. */ uploaded?: Set<string> },
): Promise<DryRun> {
  const [lead, settings] = await Promise.all([leadState(db, personId), readSettings(db)]);
  if (!lead) return { ok: false, error: "That lead doesn't exist." };
  // Settings → Sending's quiet hours, as the outbox will use them.
  const QUIET = settings.quietHours;
  const state = { ...lead, tags: new Set(lead.tags) };
  const name = lead.full_name ?? lead.email ?? (lead.phone ? formatPhone(lead.phone) : null) ?? "This lead";
  const notes: string[] = [];
  const context: RunContext = { stageAtStart: lead.stage, kindAtStart: lead.kind };

  if (d.trigger.when && !evaluate(d.trigger.when, state, context)) notes.push(`${name} doesn't match it right now (${describeCondition(d.trigger.when)}), so it wouldn't start for them. Here's what it would do if it did.`);
  if (d.subjectKey === "appointmentId") {
    const [appt] = await db.query<{ id: string; starts_at: Date | string; location: string | null }>(
      "select id, starts_at, location from spiral.appointments where person_id = $1 and status in ('booked', 'confirmed') and starts_at > $2 order by starts_at limit 1",
      [personId, o.now.toISOString()],
    );
    const startsAt = appt ? new Date(appt.starts_at) : zonedInstant(wallTime(o.timeZone, addWallDays(o.now, 1, o.timeZone)).day, 14, 0, o.timeZone);
    Object.assign(context, { appointmentId: appt?.id ?? "test", startsAt: startsAt.toISOString(), ...(appt?.location ? { place: appt.location } : {}) });
    if (!appt) notes.push(`${name} has no meeting coming up, so this test pretends one tomorrow at 2:00 PM to show the timing.`);
  }
  if (d.trigger.event === "form.submitted") Object.assign(context, { formName: "the sign-up form" });

  const steps: DryStep[] = [];
  const program = compile(d.steps);
  let t = new Date(o.now);
  // Without this server's address (a test copy), their Welcome link shows as a labelled blank, like the preview.
  const values = () => {
    const v = automationValues(context, o.timeZone, { appUrl: o.appUrl, plan: state.plan, sign: (slug) => `test-${slug}` });
    return { ...v, onboarding_link: v.onboarding_link ?? "[their Welcome form link]" };
  };
  for (let pc = 0, n = 0; pc < program.length && n < 300; n++) {
    const ins = program[pc];
    // As the engine: once they have the goal's tag (now, or from a step here), it's done.
    if (d.goal && goalReached(d.goal, state)) {
      steps.push({ at: t.toISOString(), kind: "stop", text: `Done: they're tagged “${d.goal.tag}” (${goalWords(d.goal).reached}).` });
      break;
    }
    if (ins.op === "jump") {
      pc = ins.to;
      continue;
    }
    if (ins.op === "end") {
      steps.push({ at: t.toISOString(), kind: "stop", text: "Stops here." });
      break;
    }
    if (ins.op === "branch") {
      const yes = evaluate(ins.when, state, context);
      steps.push({ at: null, kind: "check", text: `Checks whether ${describeCondition(ins.when)}: ${yes ? "yes" : "no"}.` });
      pc = yes ? pc + 1 : ins.elseAt;
      continue;
    }
    const s = ins.step;
    pc++;
    switch (s.type) {
      case "wait":
        t = waitUntil(s, t, o.timeZone);
        steps.push({ at: t.toISOString(), kind: "wait", text: describeStep(s).text });
        break;
      case "before_appointment": {
        const target = new Date(Date.parse(String(context.startsAt)) - s.minutes * 60_000);
        if (target > t) {
          t = target;
          steps.push({ at: t.toISOString(), kind: "wait", text: describeStep(s).text });
        } else steps.push({ at: t.toISOString(), kind: "skip", text: `${describeStep(s).text}: that time has passed, so it goes straight on.` });
        break;
      }
      case "email": {
        if (!state.email) {
          steps.push({ at: t.toISOString(), kind: "skip", text: `Wouldn't email: ${name} has no email address.` });
          break;
        }
        const c = composeEmail(s, state, values(), { unsubscribeUrl: null, companyAddress: "", logoUrl: null });
        if (!c.ok) steps.push({ at: t.toISOString(), kind: "skip", text: `Wouldn't email: ${c.error}` });
        else {
          // The words as written, links and all ("Try it" shows a link as its words, like an email does).
          const words = fill(s.body, state, values());
          const files = (s.attachments ?? []).map((k) => ({ name: attachmentName(d.files?.find((f) => f.key === k)?.label ?? k), missing: !o.uploaded?.has(k) }));
          for (const f of files) {
            const note = `“${f.name}” isn't uploaded yet, so an email that carries it couldn't go: upload it in Details, Files.`;
            if (f.missing && !notes.includes(note)) notes.push(note);
          }
          steps.push({
            at: t.toISOString(),
            kind: "send",
            text: `Emails ${state.email}${s.replyTo?.length ? `; their replies go to ${andList(s.replyTo)}` : ""}`,
            preview: { subject: c.email.subject, body: words.ok ? words.text.trim() : c.email.text.split("\n--\n")[0], ...(files.length ? { files } : {}) },
          });
        }
        break;
      }
      case "text": {
        if (!toE164(state.phone)) {
          steps.push({ at: t.toISOString(), kind: "skip", text: `Wouldn't text: ${cantText(state.phone)}.` });
          break;
        }
        const quiet = quietUntil(t, QUIET, theirZones(toE164(state.phone), o.timeZone));
        if (quiet && s.quietHours === "skip") {
          steps.push({ at: t.toISOString(), kind: "skip", text: "Wouldn't text: it's night where they are, and this text is skipped at night." });
          break;
        }
        // Held past its latest time, the outbox lets it go unsent ("too late"), as a real run would.
        if (quiet && quiet.getTime() - t.getTime() > s.maxLateMinutes * 60_000) {
          steps.push({ at: t.toISOString(), kind: "skip", text: `Wouldn't text: it's night where they are, and this text may go out at most ${duration(s.maxLateMinutes)} late, so it would be let go unsent.` });
          break;
        }
        // Only this text waits for the morning (the outbox holds it); the run goes straight on.
        const at = quiet ?? t;
        const c = composeText(s, state, values());
        if (!c.ok) steps.push({ at: at.toISOString(), kind: "skip", text: `Wouldn't text: ${c.error}` });
        else steps.push({ at: at.toISOString(), kind: "send", text: `Texts ${formatPhone(state.phone!)}${quiet ? " (held until the morning)" : ""}`, preview: { body: c.text } });
        break;
      }
      case "alert": {
        const c = composeText({ body: s.text }, state, values());
        steps.push({ at: t.toISOString(), kind: "send", text: "Texts the team", preview: { body: c.ok ? c.text : s.text } });
        break;
      }
      case "add_tag":
        state.tags.add(s.tag.trim().toLowerCase());
        steps.push({ at: t.toISOString(), kind: "change", text: describeStep(s).text });
        break;
      case "remove_tag":
        state.tags.delete(s.tag.trim().toLowerCase());
        steps.push({ at: t.toISOString(), kind: "change", text: describeStep(s).text });
        break;
      case "stage":
        if (s.onlyFrom && !(s.onlyFrom as string[]).includes(state.stage)) {
          steps.push({ at: t.toISOString(), kind: "skip", text: `${describeStep(s).text}: they're not in one of those stages, so it's left as it is.` });
          break;
        }
        state.stage = s.to;
        steps.push({ at: t.toISOString(), kind: "change", text: describeStep(s).text });
        break;
      case "task":
        steps.push({ at: t.toISOString(), kind: "change", text: describeStep(s).text });
        break;
    }
  }
  if (!steps.length || steps.at(-1)!.kind !== "stop")
    steps.push({ at: t.toISOString(), kind: "stop", text: d.goal ? `Finished: ${goalWords(d.goal).notReached.charAt(0).toLowerCase()}${goalWords(d.goal).notReached.slice(1)}.` : "Finished." });
  return { ok: true, lead: name, trigger: describeTrigger(d), exits: describeExits(d), goal: d.goal ? `It's done when they're tagged “${d.goal.tag}”.` : null, notes, steps };
}
