import { voiceConfig } from "@/lib/calls/server";
import { getDb } from "@/lib/db";
import { automationsFor, customFieldsFor, leadConversation, leadRecord, tagChoices, teamMembers } from "@/lib/leads/queries";
import { ConversationPanel } from "../conversation/conversation-panel";
import type { HistoryItem, LeadRecord } from "@/lib/leads/types";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { ActivityStack, type ActivitySection } from "./activity-stack";
import { AppointmentsPanel } from "./appointments-panel";
import { AutomationsPanel } from "./automations-panel";
import { DetailsPanel } from "./details-panel";
import { FilesPanel } from "./files-panel";
import { NotesPanel } from "./notes-panel";
import { PhoneLeadDetails, RecordHeader } from "./record-header";
import { RecordLayout } from "./record-layout";
import { RestoreLead } from "./restore-lead";
import { TasksPanel } from "./tasks-panel";

/**
 * One lead's whole record on its own page: who they are (About), the conversation in the middle, and
 * what to do next and what happened (Tasks, Notes, History, plus Meetings, Files and Automations when
 * there are any) on the right. `RecordLayout` arranges the columns for each width.
 */
export async function LeadRecordView({ id, viewerId, manager = false }: { id: string; viewerId: string; manager?: boolean }) {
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
      <Notice>
        <p className="font-semibold">{rec.card.name} was removed from Leads.</p>
        <p className="mt-1 text-sm text-muted-foreground">Their history is kept. Put them back to see them on the board again.</p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <RestoreLead id={rec.card.id} />
          <Link href="/leads" className="inline-flex min-h-9 items-center text-sm font-semibold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
            Back to Leads
          </Link>
        </div>
      </Notice>
    );
  }

  const pid = rec.card.id;
  const openTasks = rec.tasks.filter((t) => !t.done).length;
  const upcoming = rec.appointments.filter((a) => a.upcoming).length;
  const sections: ActivitySection[] = [
    { key: "tasks", label: "Tasks", count: openTasks || undefined, content: <TasksPanel id={pid} tasks={rec.tasks} team={team} viewerId={viewerId} /> },
    ...(rec.appointments.length
      ? [{ key: "meetings", label: "Meetings", count: upcoming || undefined, content: <AppointmentsPanel id={pid} appointments={rec.appointments} /> }]
      : []),
    { key: "notes", label: "Notes", count: rec.notes.length || undefined, content: <NotesPanel id={pid} notes={rec.notes} /> },
    ...(automations.active.length || automations.earlier
      ? [
          {
            key: "automations",
            label: "Automations",
            count: automations.active.length || undefined,
            content: <AutomationsPanel id={pid} runs={automations.active} earlier={automations.earlier} />,
          },
        ]
      : []),
    ...(rec.files.length ? [{ key: "files", label: "Files", count: rec.files.length, content: <FilesPanel id={pid} files={rec.files} /> }] : []),
    { key: "history", label: "History", content: <History rec={rec} /> },
  ];

  return (
    <RecordLayout
      personId={pid}
      header={<RecordHeader rec={rec} tagChoices={tags} calling={{ ready: Boolean(voiceConfig()), myCell }} team={team} viewerId={viewerId} />}
      about={
        <>
          <PhoneLeadDetails rec={rec} tagChoices={tags} team={team} viewerId={viewerId} />
          <DetailsPanel
          rec={rec}
          reach={conversation ? { email: conversation.composer.email, sms: conversation.composer.sms } : undefined}
          fields={fields}
          canLift={manager}
          />
        </>
      }
      conversation={conversation ? <ConversationPanel personId={pid} conversation={conversation} /> : <NoConversation />}
      activity={<ActivityStack sections={sections} />}
      tasks={{ open: rec.tasks.filter((t) => !t.done).length, overdue: rec.tasks.filter((t) => !t.done && t.due === "overdue").length }}
    />
  );
}

/** When the conversation can't be shown to this person (it only happens without access). */
function NoConversation() {
  return (
    <div className="flex min-h-48 flex-1 items-center justify-center rounded-2xl border bg-card p-6 text-center text-sm text-muted-foreground">
      The conversation isn&apos;t available.
    </div>
  );
}

/** A plain message in the page's place (a removed lead, an old link). */
function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <div className="max-w-2xl rounded-2xl border bg-card p-6 sm:p-8">{children}</div>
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
    <Notice>
      <p className="font-semibold">This lead isn&apos;t in Leads.</p>
      <p className="mt-1 text-sm text-muted-foreground">The link may be old, or they were never added. Search the board for their name or email.</p>
      <Link href="/leads" className="mt-4 inline-flex min-h-9 items-center rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        Go to Leads
      </Link>
    </Notice>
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
    <section aria-labelledby={`history-${rec.card.id}`}>
      <h3 id={`history-${rec.card.id}`} className="sr-only">
        History
      </h3>
      {rec.history.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing yet.</p>
      ) : (
        <ol className="flex flex-col">
          {rec.history.map((h, i) => (
            <li key={h.key} className="relative flex gap-3 pb-4 last:pb-0">
              {/* The timeline's line, between dots. */}
              {i < rec.history.length - 1 && <span aria-hidden className="absolute top-3 bottom-0 left-[3px] w-px bg-border" />}
              <span aria-hidden className={cn("relative mt-1.5 size-[7px] shrink-0 rounded-full", KIND_DOT[h.kind])} />
              <div className="min-w-0 text-sm leading-snug">
                <p className="break-words">
                  <span className="font-semibold">{h.actor}</span> {h.text}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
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
