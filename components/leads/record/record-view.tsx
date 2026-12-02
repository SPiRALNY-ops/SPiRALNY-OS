import { customFieldsFor, leadConversation, leadRecord, tagChoices, teamMembers } from "@/lib/leads/queries";
import { ConversationPanel } from "../conversation/conversation-panel";
import type { HistoryItem, LeadRecord } from "@/lib/leads/types";
import { cn } from "@/lib/utils";
import { DetailsPanel } from "./details-panel";
import { NotesPanel } from "./notes-panel";
import { RecordHeader } from "./record-header";
import { RestoreLead } from "./restore-lead";
import { TasksPanel } from "./tasks-panel";

/**
 * One lead's whole record: who they are, where they stand, what to do next, what the team noted,
 * and everything that happened. The same view opens over the board (a side sheet) and on its own
 * page (a shared link or a refresh).
 */
export async function LeadRecordView({ id, viewerId, variant }: { id: string; viewerId: string; variant: "sheet" | "page" }) {
  const [rec, team, conversation, tags, fields] = await Promise.all([
    leadRecord(id, viewerId),
    teamMembers(),
    leadConversation(id, viewerId),
    tagChoices(),
    customFieldsFor(id),
  ]);
  if (!rec) return <NotInLeads />;
  if (rec.status === "removed") {
    return (
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-5">
        <p className="font-semibold">{rec.card.name} was removed from Leads.</p>
        <p className="text-sm text-muted-foreground">Their history is kept. Put them back to see them on the board again.</p>
        <RestoreLead id={rec.card.id} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <RecordHeader rec={rec} variant={variant} tagChoices={tags} />
      {conversation && <ConversationPanel personId={rec.card.id} conversation={conversation} />}
      <TasksPanel id={rec.card.id} tasks={rec.tasks} team={team} viewerId={viewerId} />
      <NotesPanel id={rec.card.id} notes={rec.notes} />
      <DetailsPanel rec={rec} team={team} viewerId={viewerId} reach={conversation ? { email: conversation.composer.email, sms: conversation.composer.sms } : undefined}
        fields={fields}
      />
      <History rec={rec} />
    </div>
  );
}

export function NotInLeads() {
  return (
    <div className="rounded-xl border bg-card p-5">
      <p className="font-semibold">This lead isn&apos;t in Leads.</p>
      <p className="mt-1 text-sm text-muted-foreground">The link may be old, or they were never added. Search the board for their name or email.</p>
    </div>
  );
}

const KIND_DOT: Record<HistoryItem["kind"], string> = {
  stage: "bg-foreground",
  contact: "bg-foreground",
  note: "bg-muted-foreground",
  task: "bg-muted-foreground",
  edit: "bg-muted-foreground",
  form: "bg-brand",
  email: "bg-muted-foreground",
  other: "bg-muted-foreground",
};

function History({ rec }: { rec: LeadRecord }) {
  return (
    <section aria-labelledby="history-title">
      <h3 id="history-title" className="text-base font-bold">
        History
      </h3>
      {rec.history.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">Nothing yet.</p>
      ) : (
        <ol className="mt-3 flex flex-col">
          {rec.history.map((h, i) => (
            <li key={h.key} className="relative flex gap-3 pb-4 last:pb-0">
              {/* The timeline's line, between dots. */}
              {i < rec.history.length - 1 && <span aria-hidden className="absolute top-3 bottom-0 left-[3px] w-px bg-border" />}
              <span aria-hidden className={cn("relative mt-1.5 size-[7px] shrink-0 rounded-full", KIND_DOT[h.kind])} />
              <div className="min-w-0 text-sm">
                <p>
                  <span className="font-semibold">{h.actor}</span> {h.text}
                </p>
                <p className="text-xs text-muted-foreground">
                  {h.when}
                  {h.from ? `, from ${h.from === "Website form" ? "the website form" : h.from}` : ""}
                </p>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
