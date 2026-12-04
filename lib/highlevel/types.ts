/**
 * Shapes shared by the HighLevel import's steps (lib/highlevel/run.ts), its database writes
 * (store.ts) and Settings (status.ts). Client-safe: no database or network code.
 */
import type { FieldTarget, Facts } from "./map";
import type { Reason } from "./rules";

/** HighLevel's names for its own users, fields, pipeline stages, calendars and forms, read at the start of each run. */
export type Ref = {
  /** The HighLevel sub-account these belong to. */
  locationId: string;
  users: Record<string, { name: string | null; email: string | null }>;
  /** Custom fields by HighLevel field id. */
  fields: Record<string, { name: string; target: FieldTarget }>;
  stages: Record<string, string>;
  calendars: Record<string, string>;
  forms: Record<string, string>;
};

/** A HighLevel contact as kept in spiral.highlevel_contacts. */
export type ArchiveRow = {
  contact_id: string;
  person_id: string | null;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  tags: string[];
  source: string | null;
  state: string | null;
  assigned_user: string | null;
  opted_out: ("email" | "sms" | "call")[];
  date_added: Date | string | null;
  date_updated: Date | string | null;
  last_activity: Date | string | null;
  fields: Record<string, string>;
  reasons: Reason[];
  facts: Facts;
  /** HighLevel's tags already put on the lead (lower case); null: none yet (all of them go on). */
  tags_applied?: string[] | null;
  imported_at: Date | string | null;
  synced_at: Date | string | null;
};

export type RunKind = "preview" | "import" | "changes";
export type RunStatus = "running" | "done" | "error" | "paused";

export type Phase = "reference" | "contacts" | "signals" | "reasons" | "people" | "messages" | "records" | "files" | "finish";

/** Running totals for one run (shown in Settings while it runs and after). */
export type Counts = Partial<{
  contacts: number;
  optOutsAdded: number;
  optOutsRemoved: number;
  selected: number;
  noReach: number;
  /** Active in HighLevel in the last year, but only through automated or incoming email: they stay in the archive. */
  activeOnly: number;
  /** Spiral NY's own addresses (the team, info@, support@): never leads. */
  ownAddresses: number;
  reasons: Partial<Record<Reason, number>>;
  /** Where people would land (a preview), by stage. */
  stages: Partial<Record<string, number>>;
  /** Where the people brought over landed, by stage. */
  landed: Partial<Record<string, number>>;
  alreadyInLeads: number;
  peopleNew: number;
  peopleMatched: number;
  peopleUpdated: number;
  notes: number;
  emails: number;
  texts: number;
  calls: number;
  appointments: number;
  submissions: number;
  files: number;
  filesWaiting: number;
  filesFailed: number;
  /** Contacts that couldn't be saved (one bad record never stops the rest; the server log has why). */
  failed: number;
  /** Messages left in HighLevel, by kind (ringless voicemail, instagram, facebook, activity, other). */
  skipped: Partial<Record<string, number>>;
}>;

export type RunCursor = {
  ref?: Ref;
  /** The phases this run goes through, in order. */
  plan?: Phase[];
  /** Changes since (ISO), for a change check. */
  since?: string;
  /**
   * When the facts this run uses were read (ISO): an import that reuses a recent check starts from
   * that check's read, so the next change check reaches back to it, not to the import's own start.
   */
  basis?: string;
  // Paging state for the current phase.
  after?: unknown[];
  step?: string;
  page?: number;
  next?: string | null;
  cal?: number;
  win?: number;
  last?: string;
  errors?: number;
  resumeAfter?: string;
};

export type RunRow = {
  id: number;
  kind: RunKind;
  status: RunStatus;
  phase: Phase | null;
  cursor: RunCursor;
  progress: { done?: number; total?: number };
  counts: Counts;
  error: string | null;
  started_by: string | null;
  started_at: Date | string;
  heartbeat_at: Date | string;
  finished_at: Date | string | null;
};
