/**
 * Changes to many leads at once, from the list: each lead goes through the same change as one at a
 * time (one transaction and one history line each, the same automation events, a move only from
 * the stage the person saw), so nothing a single change guarantees is skipped. A lead that moved
 * meanwhile, or left Leads, is counted as skipped, never overwritten.
 */
import type { Db } from "@/lib/db/types";
import { automationsByTag } from "@/lib/automations/queries";
import { addTag, removeTag } from "./messaging";
import { assign, moveStage, removeLead, restoreLead } from "./mutations";
import type { ActionResult, Stage } from "./types";

/** `changed`: the leads this call really changed, so an Undo puts back only those. */
export type BulkResult = ActionResult<{ done: number; skipped: number; changed: string[] }>;

/** Each lead to its stage, only from the stage it was in when it was chosen. */
export async function bulkMove(db: Db, actorId: string, input: { items: { id: string; from: Stage; to: Stage }[] }): Promise<BulkResult> {
  const changed: string[] = [];
  const items = input.items.filter((i) => i.from !== i.to);
  for (const it of items) {
    const r = await moveStage(db, actorId, it);
    if (r.ok) changed.push(it.id);
  }
  return { ok: true, done: changed.length, skipped: items.length - changed.length, changed };
}

export async function bulkAssign(db: Db, actorId: string, input: { ids: string[]; userId: string | null }): Promise<BulkResult> {
  const changed: string[] = [];
  for (const id of input.ids) {
    const r = await assign(db, actorId, { id, userId: input.userId });
    if (!r.ok && r.error === "That teammate can't be found.") return r;
    // Only a lead this changed: one a teammate had already assigned that way stays theirs on Undo.
    if (r.ok && r.changed) changed.push(id);
  }
  return { ok: true, done: changed.length, skipped: input.ids.length - changed.length, changed };
}

/**
 * Tagging many with a tag that starts an automation that's On asks first (`code: "starts"`), here and
 * not only in the browser, so a tag list that hadn't loaded, a new tag, or an automation started by
 * any tag never skips the question. `sure` is the yes.
 */
export async function bulkTag(db: Db, actorId: string, input: { ids: string[]; name: string; sure?: boolean }): Promise<BulkResult> {
  if (!input.sure && input.ids.length > 1) {
    const live = (await automationsByTag(db)).get(input.name).filter((a) => a.mode === "on");
    if (live.length) return { ok: false, code: "starts", error: "This tag starts an automation that's On.", starts: live.map((a) => a.name) };
  }
  const changed: string[] = [];
  for (const id of input.ids) {
    const r = await addTag(db, actorId, { id, name: input.name });
    if (!r.ok && r.error === "Name the tag.") return r;
    if (r.ok && r.changed) changed.push(id);
  }
  return { ok: true, done: changed.length, skipped: input.ids.length - changed.length, changed };
}

/** Tag's Undo: the tag comes off only the leads that tagging put it on (`changed`). */
export async function bulkUntag(db: Db, actorId: string, input: { ids: string[]; name: string }): Promise<BulkResult> {
  const [tag] = await db.query<{ id: string }>("select id from spiral.tags where lower(name) = lower($1)", [input.name.trim().replace(/\s+/g, " ")]);
  const changed: string[] = [];
  for (const id of tag ? input.ids : []) {
    const r = await removeTag(db, actorId, { id, tagId: tag.id });
    if (r.ok && r.changed) changed.push(id);
  }
  return { ok: true, done: changed.length, skipped: input.ids.length - changed.length, changed };
}

/** A lead someone else removed first is skipped (and so never brought back by this Undo). */
export async function bulkRemove(db: Db, actorId: string, input: { ids: string[] }): Promise<BulkResult> {
  const changed: string[] = [];
  for (const id of input.ids) {
    const r = await removeLead(db, actorId, { id });
    if (r.ok && r.changed) changed.push(id);
  }
  return { ok: true, done: changed.length, skipped: input.ids.length - changed.length, changed };
}

/** Remove's Undo: only leads this person removed. */
export async function bulkRestore(db: Db, actorId: string, input: { ids: string[] }): Promise<BulkResult> {
  const changed: string[] = [];
  for (const id of input.ids) {
    const r = await restoreLead(db, actorId, { id, onlyMine: true });
    if (r.ok && r.changed) changed.push(id);
  }
  return { ok: true, done: changed.length, skipped: input.ids.length - changed.length, changed };
}
