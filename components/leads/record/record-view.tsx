import { voiceConfig } from "@/lib/calls/server";
import { getDb } from "@/lib/db";
import { automationsFor, customFieldsFor, leadConversation, leadRecord, tagChoices, teamMembers } from "@/lib/leads/queries";
import { ConversationPanel } from "../conversation/conversation-panel";
import type { HistoryItem, LeadRecord } from "@/lib/leads/types";
import { cn } from "@/lib/utils";
import { AppointmentsPanel } from "./appointments-panel";
import { AutomationsPanel } from "./automations-panel";
import { DetailsPanel } from "./details-panel";
import { FilesPanel } from "./files-panel";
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
  const [rec, team, conversation, tags, fields, automations, myCell] = await Promise.all([
    leadRecord(id, viewerId),
    teamMembers(),
    leadConversation(id, viewerId),
    tagChoices(),
    customFieldsFor(id),
    automationsFor(id),
    getDb().then((db) => db.query<{ cell_phone: string | null }>("select cell_phone from spiral.profiles where user_id = $1", [viewerId])).then((r) => r[0]?.cell_phone ?? null),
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
      <RecordHeader rec={rec} variant={variant} tagChoices={tags} calling={{ ready: Boolean(voiceConfig()), myCell }} />
      {conversation && <ConversationPanel personId={rec.card.id} conversation={conversation} />}
      <TasksPanel id={rec.card.id} tasks={rec.tasks} team={team} viewerId={viewerId} />
      <AppointmentsPanel id={rec.card.id} appointments={rec.appointments} />
      <AutomationsPanel id={rec.card.id} runs={automations.active} earlier={automations.earlier} />
      <NotesPanel id={rec.card.id} notes={rec.notes} />
      <DetailsPanel rec={rec} team={team} viewerId={viewerId} reach={conversation ? { email: conversation.composer.email, sms: conversation.composer.sms } : undefined}
        fields={fields}
      />
      <FilesPanel id={rec.card.id} files={rec.files} />
      <History rec={rec} />
    </div>
  );
}

/** A form's answers, folded under its history line. */
function Answers({ answers }: { answers: NonNullable<HistoryItem["answers"]> }) {
  return (
    <details className="group mt-1">
      <summary className="inline-flex min-h-6 cursor-pointer list-none items-center text-xs font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <span className="group-open:hidden">Show their answers</span>
        <span className="hidden group-open:inline">Hide their answers</span>
      </summary>
      <dl className="mt-1.5 flex flex-col gap-1.5 rounded-lg border bg-card p-2.5 text-sm">
        {answers.map((a, i) => (
          <div key={i}>
            <dt className="text-xs text-muted-foreground">{a.label}</dt>
            <dd className="break-words whitespace-pre-wrap">
              {a.file ? (
                <a href={`/api/leads/files/${a.file.id}?view=1`} target="_blank" rel="noopener" className="font-semibold underline underline-offset-4">
                  {a.file.name}
                </a>
              ) : (
                a.value
              )}
            </dd>
          </div>
        ))}
      </dl>
    </details>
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
                {h.answers && h.answers.length > 0 && <Answers answers={h.answers} />}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
