"use server";

/**
 * What the Leads page can change. Anyone can POST to a Server Action, so each one checks the
 * signed-in user and parses its input itself (the page hiding a button is not a safeguard), then
 * re-renders the page (refresh: Leads is read fresh, never cached), so the change shows at once.
 * Expected problems come back as { ok: false, error } for the page to show; only a missing login throws.
 */
import { run } from "@/lib/leads/action-kit";
import * as change from "@/lib/leads/mutations";
import { setLeadField } from "@/lib/leads/custom-fields";
import * as S from "@/lib/leads/schemas";

export async function createLead(input: unknown) {
  return run(S.CreateLead, input, change.createLead);
}
export async function moveStage(input: unknown) {
  return run(S.MoveStage, input, change.moveStage);
}
export async function updateField(input: unknown) {
  return run(S.UpdateField, input, change.updateField);
}
export async function logContact(input: unknown) {
  return run(S.LogContact, input, (db, actor, data) =>
    change.logContact(db, actor, data as Parameters<typeof change.logContact>[2]),
  );
}
export async function addNote(input: unknown) {
  return run(S.AddNote, input, change.addNote);
}
export async function editNote(input: unknown) {
  return run(S.EditNote, input, change.editNote);
}
export async function deleteNote(input: unknown) {
  return run(S.NoteRef, input, change.deleteNote);
}
export async function addTask(input: unknown) {
  return run(S.AddTask, input, change.addTask);
}
export async function completeTask(input: unknown) {
  return run(S.TaskRef, input, change.completeTask);
}
export async function reopenTask(input: unknown) {
  return run(S.TaskRef, input, change.reopenTask);
}
export async function deleteTask(input: unknown) {
  return run(S.TaskRef, input, change.deleteTask);
}
export async function assignLead(input: unknown) {
  return run(S.Assign, input, change.assign);
}
export async function removeLead(input: unknown) {
  return run(S.LeadRef, input, change.removeLead);
}
export async function restoreLead(input: unknown) {
  return run(S.LeadRef, input, change.restoreLead);
}
export async function setLeadCustomField(input: unknown) {
  return run(S.SetCustomField, input, setLeadField);
}
