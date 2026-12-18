"use client";

import { useRef, useState } from "react";
import { CircleAlert, Download, FileText, Loader2, Paperclip, Plus, Trash2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { Panel as SettingsPanel } from "@/components/settings/section";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  ACCEPT,
  attachmentName,
  emailsWithFiles,
  fileKeyFor,
  labelFromFilename,
  MAX_EMAIL_FILES_BYTES,
  MAX_FILE_BYTES,
  sizeWords,
  type AutomationFile,
} from "@/lib/automations/attachments";
import { FILE_LIMITS, type Definition, type Step } from "@/lib/automations/definition";
import { cn } from "@/lib/utils";

export type FileSlot = { key: string; label: string };
export type Uploaded = Map<string, AutomationFile>;

/** What the browser can say about a file before it's sent (the server checks the bytes too). */
function browserProblem(file: File): string | null {
  if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") return "Only PDF files can be attached.";
  if (file.size > MAX_FILE_BYTES) return `That file is ${sizeWords(file.size)}; a file can be at most ${sizeWords(MAX_FILE_BYTES)}.`;
  if (!file.size) return "That file is empty.";
  return null;
}

/** Sends one PDF to be kept as the automation's file `slot`. */
export async function uploadFile(automationKey: string, slot: string, file: File): Promise<{ ok: true; file: AutomationFile } | { ok: false; error: string }> {
  const problem = browserProblem(file);
  if (problem) return { ok: false, error: problem };
  const body = new FormData();
  body.set("slot", slot);
  body.set("file", file);
  try {
    const res = await fetch(`/api/automations/${automationKey}/files`, { method: "POST", body });
    const json = (await res.json().catch(() => ({}))) as { file?: AutomationFile; error?: string };
    if (res.ok && json.file) return { ok: true, file: json.file };
    return { ok: false, error: json.error ?? `The upload didn't work (HTTP ${res.status}). Try again.` };
  } catch {
    return { ok: false, error: "The upload didn't reach Spiral OS. Check the connection and try again." };
  }
}

/** "Dec 15", in New York time. */
const day = (iso: string, timeZone: string) => new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" }).format(new Date(iso));

/** How many emails carry each file, on any path. */
function usage(steps: Step[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const e of emailsWithFiles(steps)) for (const k of e.keys) m.set(k, (m.get(k) ?? 0) + 1);
  return m;
}

/** Takes a file off every email that carries it (an email left with none carries none). */
export function withoutFile(steps: Step[], key: string): Step[] {
  return steps.map((s) => {
    if (s.type === "email" && s.attachments?.includes(key)) {
      const rest = s.attachments.filter((k) => k !== key);
      return { ...s, attachments: rest.length ? rest : undefined };
    }
    if (s.type === "if") return { ...s, then: withoutFile(s.then, key), ...(s.else ? { else: withoutFile(s.else, key) } : {}) };
    return s;
  });
}

/** A hidden file input and the call that opens it, so a menu item or a button can choose a PDF. */
function usePicker(onPick: (file: File) => void) {
  const ref = useRef<HTMLInputElement>(null);
  const input = (
    <input
      ref={ref}
      type="file"
      accept={ACCEPT}
      // Never a tab stop or a tap target of its own: the buttons open it.
      className="hidden"
      tabIndex={-1}
      aria-hidden
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (f) onPick(f);
      }}
    />
  );
  return { input, open: () => ref.current?.click() };
}

/**
 * Details → Files: the PDFs this automation's emails can carry. Each has the name the lead sees,
 * the file as uploaded (open it to check), and how many emails carry it. Uploading is Marcel's and
 * OpsLabs' (a file goes out with every email that carries it from then on); the names and which
 * email carries which are part of the draft like everything else.
 */
export function FilesPanel({
  automationKey,
  definition: d,
  uploaded,
  canUpload,
  timeZone,
  onDefinition,
  onUploaded,
}: {
  automationKey: string;
  definition: Definition;
  uploaded: Uploaded;
  canUpload: boolean;
  timeZone: string;
  onDefinition: (fn: (d: Definition) => Definition) => void;
  onUploaded: (f: AutomationFile) => void;
}) {
  const files = d.files ?? [];
  const used = usage(d.steps);
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);

  const send = async (slot: string, file: File, then?: () => void) => {
    setBusy(slot);
    const r = await uploadFile(automationKey, slot, file);
    setBusy(null);
    if (!r.ok) return void toast.error(r.error);
    onUploaded(r.file);
    then?.();
    toast.success(`Uploaded “${r.file.filename}”`, { description: "Every email that carries it sends this one from now on." });
  };
  const replace = usePicker((file) => target && send(target, file));
  const add = usePicker((file) => {
    const label = labelFromFilename(file.name);
    const key = fileKeyFor(label, files.map((f) => f.key));
    void send(key, file, () => onDefinition((x) => ({ ...x, files: [...(x.files ?? []), { key, label }] })));
  });
  const full = files.length >= FILE_LIMITS.perAutomation;

  return (
    <SettingsPanel
      id="files"
      title="Files its emails carry"
      description={`PDFs sent with an email, like a contract to sign. Up to ${sizeWords(MAX_FILE_BYTES)} each.`}
      actions={
        canUpload && (
          <Button variant="outline" size="sm" disabled={full || busy !== null} onClick={add.open}>
            {busy && !files.some((f) => f.key === busy) ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Plus aria-hidden className="size-4" />}
            Add a PDF
          </Button>
        )
      }
    >
      {add.input}
      {replace.input}
      {files.length === 0 ? (
        <p className="px-5 py-4 text-sm text-muted-foreground">
          {canUpload ? "None yet. Add a PDF here, then attach it to an email in the Builder." : "None yet. Marcel or OpsLabs adds the PDFs an email can carry."}
        </p>
      ) : (
        <ul className="divide-y">
          {files.map((f, i) => {
            const up = uploaded.get(f.key);
            const n = used.get(f.key) ?? 0;
            return (
              <li key={f.key} className="flex flex-col gap-1.5 px-5 py-4">
                {/* The name has the row to itself, so a long one reads whole in half the page (under About it);
                    what it is and the buttons share the line under it, which wraps on a phone. */}
                <Input
                  aria-label={`Name of file ${i + 1}, as the lead sees it`}
                  value={f.label}
                  maxLength={120}
                  onChange={(e) => onDefinition((x) => ({ ...x, files: (x.files ?? []).map((y) => (y.key === f.key ? { ...y, label: e.target.value } : y)) }))}
                  className="px-2 font-semibold"
                />
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <p className={cn("min-w-0 flex-1 basis-56 text-sm", up ? "text-muted-foreground" : "flex items-start gap-1.5 font-semibold text-bad")}>
                    {up ? (
                      <>
                        {sizeWords(up.sizeBytes)}, uploaded {day(up.uploadedAt, timeZone)}
                        {up.uploadedBy ? ` by ${up.uploadedBy}` : ""}. {n ? `${n === 1 ? "1 email carries" : `${n} emails carry`} it.` : "No email carries it yet."}
                      </>
                    ) : (
                      <>
                        <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                        Not uploaded yet: {canUpload ? "upload it" : "Marcel or OpsLabs uploads it"} before this goes to Test or On.
                      </>
                    )}
                  </p>
                  <span className="ml-auto flex shrink-0 gap-1">
                    {up && (
                      <Button asChild variant="ghost" size="icon" title={`Download ${up.filename} to check it`}>
                        <a href={`/api/automations/${automationKey}/files/${f.key}`} aria-label={`Download “${f.label}” to check it`}>
                          <Download aria-hidden className="size-4" />
                        </a>
                      </Button>
                    )}
                    {canUpload && (
                      <Button
                        variant="ghost"
                        size="icon"
                        title={up ? "Replace it" : "Upload it"}
                        aria-label={`${up ? "Replace" : "Upload"} “${f.label}”`}
                        disabled={busy !== null}
                        onClick={() => {
                          setTarget(f.key);
                          replace.open();
                        }}
                      >
                        {busy === f.key ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Upload aria-hidden className="size-4" />}
                      </Button>
                    )}
                    <Button variant="ghost" size="icon" title="Remove it" aria-label={`Remove “${f.label}”`} onClick={() => setRemoving(f.key)}>
                      <Trash2 aria-hidden className="size-4" />
                    </Button>
                  </span>
                </div>
                {removing === f.key && (
                  <div role="group" aria-label={`Remove “${f.label}”`} className="flex flex-wrap items-center gap-2 text-sm">
                    {n ? `Take it off ${n === 1 ? "the email that carries" : `the ${n} emails that carry`} it, and remove it?` : "Remove it?"}
                    <span className="flex gap-2">
                      <Button
                        size="sm"
                        onClick={() => {
                          onDefinition((x) => ({ ...x, steps: withoutFile(x.steps, f.key), files: (x.files ?? []).filter((y) => y.key !== f.key) }));
                          setRemoving(null);
                        }}
                      >
                        Remove
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setRemoving(null)}>
                        Keep it
                      </Button>
                    </span>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {full && <p className="px-5 py-3 text-sm text-muted-foreground">That&apos;s the most an automation can have ({FILE_LIMITS.perAutomation}).</p>}
    </SettingsPanel>
  );
}

/**
 * An email step's files: the ones it carries (each can come off), and "Attach a file" with the
 * automation's other files, or a new PDF (uploaded at once, then attached).
 */
export function EmailFiles({
  step: s,
  slots,
  uploaded,
  canUpload,
  onAttach,
  onDetach,
  onUploadNew,
}: {
  step: Extract<Step, { type: "email" }>;
  slots: FileSlot[];
  uploaded: Uploaded;
  canUpload: boolean;
  onAttach: (key: string) => void;
  onDetach: (key: string) => void;
  /** Uploads a new PDF and attaches it; resolves when done (an error is already said). */
  onUploadNew: (file: File) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const carried = s.attachments ?? [];
  const total = (keys: string[]) => keys.reduce((n, k) => n + (uploaded.get(k)?.sizeBytes ?? 0), 0);
  const others = slots.filter((f) => !carried.includes(f.key));
  const full = carried.length >= FILE_LIMITS.perEmail;
  const picker = usePicker(async (file) => {
    if (file.size + total(carried) > MAX_EMAIL_FILES_BYTES)
      return void toast.error(`With that file this email would carry ${sizeWords(file.size + total(carried))}; an email can carry ${sizeWords(MAX_EMAIL_FILES_BYTES)}.`);
    setBusy(true);
    await onUploadNew(file);
    setBusy(false);
  });
  const attach = (key: string) => {
    const sum = total([...carried, key]);
    if (sum > MAX_EMAIL_FILES_BYTES) return void toast.error(`With it this email would carry ${sizeWords(sum)}; an email can carry ${sizeWords(MAX_EMAIL_FILES_BYTES)}.`);
    onAttach(key);
  };
  const label = (k: string) => slots.find((f) => f.key === k)?.label ?? k;

  return (
    <div className="flex flex-col gap-2">
      {picker.input}
      <p id={`files-${s.id}`} className="text-sm font-semibold">
        Files it carries
      </p>
      {carried.length > 0 ? (
        <ul aria-labelledby={`files-${s.id}`} className="flex flex-col gap-2">
          {carried.map((k) => {
            const up = uploaded.get(k);
            return (
              <li key={k} className={cn("flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-sm", !up && "border-bad")}>
                {up ? <Paperclip aria-hidden className="size-4 shrink-0 text-muted-foreground" /> : <CircleAlert aria-hidden className="size-4 shrink-0 text-bad" />}
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 font-semibold break-words">{attachmentName(label(k))}</span>
                  <span className={cn("block text-xs", up ? "text-muted-foreground" : "font-semibold text-bad")}>{up ? sizeWords(up.sizeBytes) : "Not uploaded yet (Details, Files)"}</span>
                </span>
                <Button variant="ghost" size="icon" aria-label={`Take “${label(k)}” off this email`} title="Take it off this email" onClick={() => onDetach(k)}>
                  <X aria-hidden className="size-4" />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">None. Attach a PDF to send it with this email.</p>
      )}
      {!full && (others.length > 0 || canUpload) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="self-start" disabled={busy}>
              {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Paperclip aria-hidden className="size-4" />}
              Attach a file
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-w-80">
            {others.length > 0 && <DropdownMenuLabel>Its files</DropdownMenuLabel>}
            {others.map((f) => (
              <DropdownMenuItem key={f.key} onSelect={() => attach(f.key)}>
                <FileText aria-hidden className="size-4" />
                <span className="truncate">{f.label}</span>
                {!uploaded.has(f.key) && <span className="ml-auto shrink-0 text-xs text-muted-foreground">not uploaded</span>}
              </DropdownMenuItem>
            ))}
            {others.length > 0 && canUpload && <DropdownMenuSeparator />}
            {canUpload && (
              <DropdownMenuItem onSelect={picker.open}>
                <Upload aria-hidden className="size-4" />
                Upload a new PDF…
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <p className="text-xs text-muted-foreground">
        Up to {FILE_LIMITS.perEmail} PDFs, {sizeWords(MAX_EMAIL_FILES_BYTES)} in all. Their names and files are in Details, Files.
      </p>
    </div>
  );
}
