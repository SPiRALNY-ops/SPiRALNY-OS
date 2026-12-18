"use client";

import { useRef, useState } from "react";
import { Mail, MessageSquareText, Plus, TextCursorInput } from "lucide-react";
import { toast } from "sonner";
import { deleteTemplate, saveTemplate } from "@/app/(os)/settings/actions";
import { selectClass } from "@/components/leads/add-lead-dialog";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { TokenEditor, type TokenField } from "@/components/ui/token-editor";
import type { TemplateRow } from "@/lib/messaging/admin";
import { MERGE_FIELDS } from "@/lib/messaging/render";
import type { Channel } from "@/lib/messaging/types";
import { fieldLabel, hint, Panel, Section } from "./section";

/** What a template can fill in: theirs, and yours (whoever sends it). */
const TEMPLATE_FIELDS: TokenField[] = MERGE_FIELDS.map((f) => ({
  key: f.key,
  label: f.label,
  fallback: f.key === "first_name" ? "there" : f.key === "my_first_name" ? "the team" : undefined,
}));

type Draft = { id: string | null; name: string; channel: Channel; subject: string; body: string; format: "text" | "html" };
const blank = (channel: Channel): Draft => ({ id: null, name: "", channel, subject: "", body: "", format: "text" });

/** Shared emails and texts the team picks in the composer (and automations will use). */
export function TemplatesSection({ templates }: { templates: TemplateRow[] }) {
  const [editing, setEditing] = useState<Draft | null>(null);
  // The button that opened the editor ("New email", "New text" or a template's row) gets the focus back when it closes.
  const opener = useRef<string | null>(null);
  const open = (draft: Draft, from: string) => {
    opener.current = from;
    setEditing(draft);
  };
  const close = () => {
    setEditing(null);
    const from = opener.current;
    if (from) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-opens="${from}"]`)?.focus());
  };
  const email = templates.filter((t) => t.channel === "email");
  const sms = templates.filter((t) => t.channel === "sms");
  return (
    <Section
      id="templates"
      title="Templates"
      intro="Messages the team uses again and again. Details like their first name are filled in for each lead."
      actions={
        !editing && (
          <>
            <Button type="button" variant="outline" data-opens="new-email" onClick={() => open(blank("email"), "new-email")}>
              <Plus aria-hidden />
              New email
            </Button>
            <Button type="button" variant="outline" data-opens="new-sms" onClick={() => open(blank("sms"), "new-sms")}>
              <Plus aria-hidden />
              New text
            </Button>
          </>
        )
      }
    >
      {/* Keyed: choosing another template while one is open shows that one's words, not the first's. */}
      {editing && <Editor key={editing.id ?? `new-${editing.channel}`} draft={editing} onDone={close} />}
      {templates.length === 0 && !editing ? (
        <p className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">No templates yet. Make one for a text or email the team sends often; it shows up under Templates when writing to a lead.</p>
      ) : (
        <div className="grid items-start gap-6 xl:grid-cols-2">
          {[
            { list: email, label: "Emails", Icon: Mail },
            { list: sms, label: "Texts", Icon: MessageSquareText },
          ].map(({ list, label, Icon }) =>
            list.length ? (
              <Panel
                key={label}
                id={`templates-${label}`}
                title={
                  <span className="flex items-center gap-2">
                    <Icon aria-hidden className="size-4" />
                    {label} <span className="font-normal text-muted-foreground">{list.length}</span>
                  </span>
                }
              >
                <ul className="divide-y">
                  {list.map((t) => (
                    <li key={t.id}>
                      <button
                        type="button"
                        data-opens={t.id}
                        onClick={() => open({ id: t.id, name: t.name, channel: t.channel, subject: t.subject ?? "", body: t.body, format: t.format }, t.id)}
                        className="flex w-full flex-col items-start gap-0.5 px-5 py-3 text-left hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                      >
                        <span className="text-sm font-semibold">{t.name}</span>
                        <span className="line-clamp-1 text-[13px] text-muted-foreground">
                          {t.format === "html" ? `Designed email: ${t.subject}` : t.channel === "email" ? `${t.subject}: ${t.body}` : t.body}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </Panel>
            ) : null,
          )}
        </div>
      )}
    </Section>
  );
}

function Editor({ draft, onDone }: { draft: Draft; onDone: () => void }) {
  const [d, setD] = useState(draft);
  const [confirming, setConfirming] = useState(false);
  const body = useRef<HTMLTextAreaElement>(null);
  const { pending, run } = useLeadAction();
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  const insert = (key: string) => {
    const el = body.current;
    const token = `{{${key}}}`;
    const start = el?.selectionStart ?? d.body.length;
    const end = el?.selectionEnd ?? d.body.length;
    set({ body: d.body.slice(0, start) + token + d.body.slice(end) });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };
  const html = d.channel === "email" && d.format === "html";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveTemplate({ ...d, subject: d.channel === "email" ? d.subject : null }), {
          onOk: () => {
            toast.success("Template saved");
            onDone();
          },
        });
      }}
      onKeyDown={(e) => {
        // Escape closes what's open inside first (a menu, a field's or a link's box), then the editor, unsaved.
        if (e.key !== "Escape" || e.defaultPrevented || e.currentTarget.querySelector('[role="group"]')) return;
        e.preventDefault();
        onDone();
      }}
      className="flex flex-col gap-4 rounded-2xl border bg-card p-4 sm:p-5"
      aria-label={d.id ? `Edit ${draft.name}` : "New template"}
    >
      <p className="font-bold">
        {d.id ? `Edit “${draft.name}”` : d.channel === "email" ? "New email template" : "New text template"}
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Name</span>
          <Input value={d.name} onChange={(e) => set({ name: e.target.value })} maxLength={80} placeholder="Welcome: 100% plan" className="h-9" />
        </label>
        {d.channel === "email" && (
          <label className="flex flex-col gap-1.5">
            <span className={fieldLabel}>Kind</span>
            <select value={d.format} onChange={(e) => set({ format: e.target.value as Draft["format"] })} className={selectClass}>
              <option value="text">Written (Spiral NY&apos;s layout)</option>
              <option value="html">Designed (HTML, sent as it is)</option>
            </select>
          </label>
        )}
        {d.channel === "email" && (
          <label className="flex flex-col gap-1.5 sm:col-span-2">
            <span className={fieldLabel}>Subject</span>
            <Input value={d.subject} onChange={(e) => set({ subject: e.target.value })} maxLength={200} className="h-9" />
          </label>
        )}
      </div>
      {html ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-end justify-between gap-2">
            <label htmlFor="template-body" className={fieldLabel}>
              HTML
            </label>
            <Popover>
              <PopoverTrigger asChild>
                <Button type="button" variant="outline" size="sm">
                  <TextCursorInput aria-hidden />
                  Insert a field
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-64 p-1.5">
                <ul className="flex flex-col">
                  {MERGE_FIELDS.map((f) => (
                    <li key={f.key}>
                      <button
                        type="button"
                        onClick={() => insert(f.key)}
                        className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        {f.label}
                        <code className="text-xs text-muted-foreground">{`{{${f.key}}}`}</code>
                      </button>
                    </li>
                  ))}
                </ul>
              </PopoverContent>
            </Popover>
          </div>
          <Textarea id="template-body" ref={body} value={d.body} onChange={(e) => set({ body: e.target.value })} rows={12} className="font-mono text-xs" />
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {/* Written words: fields as chips (click one to say what goes there when it's blank). */}
          <TokenEditor
            id="template-body"
            label="Message"
            labelClassName={fieldLabel}
            value={d.body}
            onChange={(body) => set({ body })}
            fields={TEMPLATE_FIELDS}
            rows={6}
            describedBy="template-body-hint"
          />
          <p id="template-body-hint" className={hint}>
            A field with nothing to fill stops the send instead of leaving a gap: click it to give it words to use instead.
          </p>
        </div>
      )}
      {html && d.body.trim() && (
        <div className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Preview</span>
          <iframe
            title="Preview of the designed email"
            sandbox=""
            srcDoc={`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https:; style-src 'unsafe-inline'">${d.body}`}
            className="h-96 w-full rounded-lg border bg-white"
          />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={pending}>
          Save template
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        {d.id &&
          (confirming ? (
            <span className="ml-auto flex items-center gap-2">
              <span className="text-xs font-semibold">Delete it for everyone?</span>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={pending}
                onClick={() => run(() => deleteTemplate({ id: d.id }), { onOk: () => (toast("Template deleted"), onDone()) })}
              >
                Delete
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                Keep
              </Button>
            </span>
          ) : (
            <Button type="button" variant="ghost" className="ml-auto" onClick={() => setConfirming(true)}>
              Delete template
            </Button>
          ))}
      </div>
    </form>
  );
}
