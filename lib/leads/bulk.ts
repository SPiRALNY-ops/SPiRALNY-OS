/**
 * Changes to many leads at once, from the list: each lead goes through the same change as one at a
 * time (one transaction and one history line each, the same automation events, a move only from
 * the stage the person saw), so nothing a single change guarantees is skipped. A lead that moved
 * meanwhile, or left Leads, is counted as skipped, never overwritten.
 */
import type { Db } from "@/lib/db/types";
import { addTag } from "./messaging";
import { assign, moveStage, removeLead, restoreLead } from "./mutations";
import type { ActionResult, Stage } from "./types";

export type BulkResult = ActionResult<{ done: number; skipped: number }>;

/** Each lead to its stage, only from the stage it was in when it was chosen. */
export async function bulkMove(db: Db, actorId: string, input: { items: { id: string; from: Stage; to: Stage }[] }): Promise<BulkResult> {
  let done = 0;
  for (const it of input.items) {
    if (it.from === it.to) continue;
    const r = await moveStage(db, actorId, it);
    if (r.ok) done++;
  }
  return { ok: true, done, skipped: input.items.filter((i) => i.from !== i.to).length - done };
}

export async function bulkAssign(db: Db, actorId: string, input: { ids: string[]; userId: string | null }): Promise<BulkResult> {
  let done = 0;
  for (const id of input.ids) {
    const r = await assign(db, actorId, { id, userId: input.userId });
    if (!r.ok && r.error === "That teammate can't be found.") return r;
    if (r.ok) done++;
  }
  return { ok: true, done, skipped: input.ids.length - done };
}

export async function bulkTag(db: Db, actorId: string, input: { ids: string[]; name: string }): Promise<BulkResult> {
  let done = 0;
  for (const id of input.ids) {
    const r = await addTag(db, actorId, { id, name: input.name });
    if (!r.ok && r.error === "Name the tag.") return r;
    if (r.ok) done++;
  }
  return { ok: true, done, skipped: input.ids.length - done };
}

export async function bulkRemove(db: Db, actorId: string, input: { ids: string[] }): Promise<BulkResult> {
  for (const id of input.ids) await removeLead(db, actorId, { id });
  return { ok: true, done: input.ids.length, skipped: 0 };
}

export async function bulkRestore(db: Db, actorId: string, input: { ids: string[] }): Promise<BulkResult> {
  for (const id of input.ids) await restoreLead(db, actorId, { id });
  return { ok: true, done: input.ids.length, skipped: 0 };
}
