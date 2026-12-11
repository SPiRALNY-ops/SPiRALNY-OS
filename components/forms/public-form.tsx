"use client";

import { useEffect, useRef, useState } from "react";
import { Eye, EyeOff, ImagePlus, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { checkAnswers, PHOTO_TYPES, type FileInfo } from "@/lib/forms/answers";
import type { Field, FormDefinition } from "@/lib/forms/definition";
import { cn } from "@/lib/utils";

// lib/forms/security.ts HONEYPOT (server-only module, so the name is repeated here).
const HONEYPOT_FIELD = "website";

const AUTOCOMPLETE: Record<string, string> = { full_name: "name", first_name: "given-name", last_name: "family-name", email: "email", phone: "tel" };

/**
 * A Spiral OS form as the public sees it. Checks answers as they're sent (the server checks again),
 * says what's wrong next to each field, and keeps what was typed when something fails. Optional
 * fields say "(optional)"; nothing is marked with a bare asterisk. In a frame on spiralny.com it
 * reports its height so the frame grows with it.
 */
export function PublicForm({
  slug,
  definition: d,
  stamp,
  token,
  prefill,
  embed,
  preview = false,
  needsContact = true,
}: {
  slug: string;
  definition: FormDefinition;
  stamp: string;
  token: string;
  prefill: Record<string, string>;
  embed: boolean;
  /** Settings' preview: checks the answers, never sends. */
  preview?: boolean;
  /** Every form but a Welcome form (its link says who): an email or a phone must be given. */
  needsContact?: boolean;
}) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const thanks = useRef<HTMLHeadingElement>(null);
  const summary = useRef<HTMLParagraphElement>(null);

  // In a frame: tell the page around it how tall the form is.
  useEffect(() => {
    if (!embed || window.parent === window) return;
    const send = () => window.parent.postMessage({ type: "spiral-form:height", slug, height: Math.ceil(document.documentElement.scrollHeight) }, "*");
    const ro = new ResizeObserver(send);
    ro.observe(document.body);
    send();
    return () => ro.disconnect();
  }, [embed, slug]);

  useEffect(() => {
    if (done) thanks.current?.focus();
  }, [done]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sending) return;
    const data = new FormData(e.currentTarget);
    const input: Record<string, string | FileInfo | null> = {};
    for (const f of d.fields) {
      const v = data.get(f.key);
      input[f.key] = v instanceof File ? (v.size ? { name: v.name, type: v.type, size: v.size } : null) : typeof v === "string" ? v : null;
    }
    const checked = checkAnswers(d, input, { needsContact });
    if (!checked.ok) return showErrors(checked.errors);
    setErrors({});
    setProblem(null);
    if (preview) {
      setProblem("The answers look right. This is a preview, so nothing was sent.");
      return;
    }
    setSending(true);
    data.set("_page", embed ? document.referrer || location.href : location.href);
    try {
      const res = await fetch(`/api/forms/${slug}`, { method: "POST", body: data });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; errors?: Record<string, string> };
      if (res.ok && body.ok) setDone(true);
      else if (body.errors) showErrors(body.errors);
      else showProblem(body.error ?? "Something went wrong. Please try again.");
    } catch {
      showProblem("It didn't send: check your connection and try again.");
    } finally {
      setSending(false);
    }
  }

  function showErrors(next: Record<string, string>) {
    setErrors(next);
    const n = Object.keys(next).length;
    setProblem(n === 1 ? "One answer needs a look." : `${n} answers need a look.`);
    const first = d.fields.find((f) => next[f.key]);
    if (first) requestAnimationFrame(() => form.current?.querySelector<HTMLElement>(`[name="${first.key}"]`)?.focus());
  }
  function showProblem(text: string) {
    setProblem(text);
    requestAnimationFrame(() => summary.current?.focus());
  }

  // In Settings' preview the page already has its own title, so the form's is a level below it.
  const Title = preview ? "h2" : "h1";

  if (done)
    return (
      <div className="flex flex-col gap-2 py-6 text-center" role="status">
        <Title ref={thanks} tabIndex={-1} className="text-2xl font-bold outline-none">
          {d.thanks.title}
        </Title>
        {d.thanks.body && <p className="text-muted-foreground">{d.thanks.body}</p>}
      </div>
    );

  return (
    <form ref={form} onSubmit={onSubmit} noValidate className="flex flex-col gap-5" aria-labelledby={`title-${slug}`}>
      <div className="flex flex-col gap-2">
        <Title id={`title-${slug}`} className="text-2xl font-bold tracking-tight">
          {d.title}
        </Title>
        {d.intro && <p className="text-muted-foreground">{d.intro}</p>}
      </div>
      {d.fields.map((f) => (
        <FieldInput key={f.key} idPrefix={preview ? "preview-" : "f-"} field={f} error={errors[f.key]} initial={prefill[f.key]} links={d.links} onChange={() => errors[f.key] && setErrors((all) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== f.key)))} />
      ))}
      {/* People never see or fill this; bots do. Its label says nothing a browser's autofill or a
          password manager would fill, so a person's form is never mistaken for a bot's. */}
      <div aria-hidden className="absolute -left-[10000px] h-px w-px overflow-hidden">
        <label>
          Leave this empty
          <input type="text" name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" data-1p-ignore data-lpignore="true" data-form-type="other" />
        </label>
      </div>
      <input type="hidden" name="_t" value={stamp} />
      {token && <input type="hidden" name="_l" value={token} />}
      {problem && (
        <p
          ref={summary}
          tabIndex={-1}
          role="alert"
          className={cn("rounded-xl border bg-card px-3 py-2 text-sm font-semibold outline-none", Object.keys(errors).length || !preview ? "border-bad text-bad" : "")}
        >
          {problem}
        </p>
      )}
      <Button type="submit" size="lg" disabled={sending} className="self-start">
        {sending && <Loader2 aria-hidden className="size-4 animate-spin" />}
        {sending ? "Sending…" : d.submitLabel}
      </Button>
    </form>
  );
}

function FieldInput({
  idPrefix,
  field: f,
  error,
  initial,
  links,
  onChange,
}: {
  idPrefix: string;
  field: Field;
  error?: string;
  initial?: string;
  links?: FormDefinition["links"];
  onChange: () => void;
}) {
  const id = `${idPrefix}${f.key}`;
  const describedBy = [f.help ? `${id}-help` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
  const common = { id, name: f.key, "aria-invalid": error ? true : undefined, "aria-describedby": describedBy, onChange };
  const label = (
    <label htmlFor={id} className="text-sm font-semibold">
      {f.label}
      {!f.required && <span className="font-normal text-muted-foreground"> (optional)</span>}
    </label>
  );
  const help = f.help && (
    <p id={`${id}-help`} className="text-xs text-muted-foreground">
      {f.help}
    </p>
  );
  const err = error && (
    <p id={`${id}-error`} className="text-sm font-semibold text-bad">
      {error}
    </p>
  );

  if (f.type === "checkbox" || f.type === "sms_consent") {
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex items-start gap-3">
          <input type="checkbox" {...common} className="mt-0.5 size-5 shrink-0 accent-[#252526]" />
          <label htmlFor={id} className="text-sm">
            {f.label}
            {f.type === "sms_consent" && (links?.privacy || links?.terms) && (
              <>
                {" "}
                {links.privacy && (
                  <a href={links.privacy} target="_blank" rel="noopener noreferrer" className="font-semibold underline underline-offset-2">
                    Privacy Policy
                  </a>
                )}
                {links.privacy && links.terms && " and "}
                {links.terms && (
                  <a href={links.terms} target="_blank" rel="noopener noreferrer" className="font-semibold underline underline-offset-2">
                    Terms
                  </a>
                )}
                .
              </>
            )}
            {f.type === "checkbox" && !f.required && <span className="text-muted-foreground"> (optional)</span>}
          </label>
        </div>
        {help}
        {err}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      {label}
      {help}
      {f.type === "long_text" ? (
        <Textarea {...common} defaultValue={initial} rows={5} maxLength={5000} className="text-base sm:text-sm" />
      ) : f.type === "select" ? (
        <select {...common} defaultValue={initial ?? ""} className="h-10 w-full rounded-md border border-input bg-card px-3 text-base sm:text-sm">
          <option value="" disabled>
            Choose…
          </option>
          {f.options?.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      ) : f.type === "photo" ? (
        <PhotoInput {...common} />
      ) : f.type === "password" ? (
        <PasswordInput {...common} />
      ) : (
        <Input
          {...common}
          type={f.type === "email" ? "email" : f.type === "phone" ? "tel" : "text"}
          inputMode={f.type === "email" ? "email" : f.type === "phone" ? "tel" : undefined}
          autoComplete={(f.target && AUTOCOMPLETE[f.target]) || (f.type === "email" ? "email" : f.type === "phone" ? "tel" : undefined)}
          defaultValue={initial}
          maxLength={f.type === "email" ? 254 : 300}
          className="h-10 text-base sm:text-sm"
        />
      )}
      {err}
    </div>
  );
}

type Common = { id: string; name: string; "aria-invalid"?: boolean; "aria-describedby"?: string; onChange: () => void };

function PasswordInput(props: Common) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <Input {...props} type={shown ? "text" : "password"} autoComplete="new-password" maxLength={100} className="h-10 pr-12 text-base sm:text-sm" />
      <button
        type="button"
        onClick={() => setShown((s) => !s)}
        aria-label={shown ? "Hide the password" : "Show the password"}
        aria-pressed={shown}
        className="absolute top-1/2 right-1.5 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        {shown ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
      </button>
    </div>
  );
}

function PhotoInput(props: Common) {
  const [preview, setPreview] = useState<{ url: string; name: string } | null>(null);
  useEffect(() => () => (preview ? URL.revokeObjectURL(preview.url) : undefined), [preview]);
  return (
    <div className="flex items-center gap-4">
      <div className={cn("flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-muted", preview && "border-solid")}>
        {preview ? (
          // eslint-disable-next-line @next/next/no-img-element -- a local preview of the chosen file
          <img src={preview.url} alt="" className="size-full object-cover" />
        ) : (
          <ImagePlus aria-hidden className="size-6 text-muted-foreground" />
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <input
          {...props}
          type="file"
          accept={PHOTO_TYPES.join(",")}
          onChange={(e) => {
            props.onChange();
            const file = e.currentTarget.files?.[0];
            setPreview(file ? { url: URL.createObjectURL(file), name: file.name } : null);
          }}
          className="max-w-full text-sm file:mr-3 file:inline-flex file:min-h-9 file:cursor-pointer file:rounded-full file:border-0 file:bg-primary file:px-4 file:text-sm file:font-semibold file:text-primary-foreground"
        />
        <span className="text-xs text-muted-foreground">JPEG, PNG or WebP, up to 10 MB.</span>
      </div>
    </div>
  );
}
