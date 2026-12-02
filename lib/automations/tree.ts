/**
 * Editing an automation's steps as a tree, without changing the original (the builder keeps each
 * version of the draft): where a step is, inserting a new one at a "+", changing, removing and
 * moving one within its list. Steps are found by id (ids are unique in a definition). Client-safe.
 */
import type { Step } from "./definition";

/** A list of steps: the top level, or one side of an "if". */
export type ListRef = { parent: null } | { parent: string; side: "then" | "else" };

export type NewStepType = Exclude<Step["type"], never>;

/** Every id in the tree. */
export function allIds(steps: Step[]): string[] {
  return steps.flatMap((s) => [s.id, ...(s.type === "if" ? [...allIds(s.then), ...allIds(s.else ?? [])] : [])]);
}

/** "email_3": the first free id for a type. */
export function freshId(steps: Step[], type: Step["type"]): string {
  const taken = new Set(allIds(steps));
  for (let n = 1; ; n++) if (!taken.has(`${type}_${n}`)) return `${type}_${n}`;
}

/** A new step of a type, filled so it can run as it is (a person changes the words). */
export function newStep(steps: Step[], type: Step["type"]): Step {
  const id = freshId(steps, type);
  switch (type) {
    case "email":
      return { id, type, subject: "A note from SPiRALNY", body: "Hi {{first_name|there}},\n\nWrite your message here.\n\nWarmest regards,\nThe SPiRALNY team", maxLateMinutes: 1440 };
    case "text":
      return { id, type, body: "Hi {{first_name|there}}, it's SPiRALNY. Reply STOP to opt out.", maxLateMinutes: 1440, quietHours: "defer" };
    case "alert":
      return { id, type, text: "Spiral OS: {{full_name|a lead}} needs a call." };
    case "wait":
      return { id, type, days: 1 };
    case "before_appointment":
      return { id, type, minutes: 60 };
    case "if":
      return { id, type, when: { hasEmail: true }, then: [], else: [] };
    case "add_tag":
    case "remove_tag":
      return { id, type, tag: "" };
    case "stage":
      return { id, type, to: "contacted" };
    case "task":
      return { id, type, title: "Call them", dueInDays: 0 };
    case "end":
      return { id, type };
  }
}

const mapLists = (steps: Step[], fn: (list: Step[], ref: ListRef) => Step[], ref: ListRef = { parent: null }): Step[] =>
  fn(steps, ref).map((s) =>
    s.type === "if"
      ? { ...s, then: mapLists(s.then, fn, { parent: s.id, side: "then" }), else: mapLists(s.else ?? [], fn, { parent: s.id, side: "else" }) }
      : s,
  );

const same = (a: ListRef, b: ListRef) => (a.parent === null ? b.parent === null : b.parent === a.parent && (b as { side: string }).side === (a as { side: string }).side);

export function insertStep(steps: Step[], at: ListRef, index: number, step: Step): Step[] {
  return mapLists(steps, (list, ref) => (same(ref, at) ? [...list.slice(0, index), step, ...list.slice(index)] : list));
}

export function updateStep(steps: Step[], id: string, patch: Partial<Step>): Step[] {
  return mapLists(steps, (list) => list.map((s) => (s.id === id ? ({ ...s, ...patch } as Step) : s)));
}

/** Replaces a step whole (when a change must drop fields, like a wait switching from days to a time). */
export function replaceStep(steps: Step[], id: string, next: Step): Step[] {
  return mapLists(steps, (list) => list.map((s) => (s.id === id ? next : s)));
}

export function removeStep(steps: Step[], id: string): Step[] {
  return mapLists(steps, (list) => list.filter((s) => s.id !== id));
}

/** Moves a step up (-1) or down (+1) within its own list. */
export function moveStep(steps: Step[], id: string, by: -1 | 1): Step[] {
  return mapLists(steps, (list) => {
    const i = list.findIndex((s) => s.id === id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= list.length) return list;
    const next = [...list];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });
}

export function findStep(steps: Step[], id: string): Step | null {
  for (const s of steps) {
    if (s.id === id) return s;
    if (s.type === "if") {
      const found = findStep(s.then, id) ?? findStep(s.else ?? [], id);
      if (found) return found;
    }
  }
  return null;
}

/** Where a step sits: its list and index (for "move up" being possible). */
export function positionOf(steps: Step[], id: string): { index: number; length: number } | null {
  let out: { index: number; length: number } | null = null;
  mapLists(steps, (list) => {
    const i = list.findIndex((s) => s.id === id);
    if (i >= 0) out = { index: i, length: list.length };
    return list;
  });
  return out;
}
