"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Code, Link2, TextCursorInput } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { canonicalField, chipName, fieldToken, linkToken, tokenize, type Segment } from "@/lib/tokens";
import { cn } from "@/lib/utils";

/** A field the menu offers: its key, its words in the menu, the fallback it's inserted with, and whether it can be a link's address. */
export type TokenField = { key: string; label: string; fallback?: string; asLink?: boolean };

// Chips are drawn by hand (the editor's DOM isn't React's), so their classes live here where Tailwind sees them.
const CHIP = "mx-px inline-block cursor-pointer rounded-md border bg-muted px-1.5 align-baseline text-[0.86em] leading-[1.5] font-semibold text-foreground select-none hover:border-foreground/40";
const CHIP_BAD = "mx-px inline-block cursor-pointer rounded-md border border-bad px-1.5 align-baseline text-[0.86em] leading-[1.5] font-semibold text-bad select-none";
const LINK = "cursor-pointer font-semibold underline decoration-1 underline-offset-4 select-none hover:decoration-2";
const BUTTON = "inline-block cursor-pointer rounded-full bg-primary px-3 align-baseline text-[0.86em] leading-[1.75] font-semibold text-primary-foreground select-none";
const SELECTED = "ring-2 ring-ring ring-offset-1 ring-offset-background";
const MUTED = "font-normal text-muted-foreground";
const LINK_ICON =
  '<svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="display:inline;vertical-align:-1px;margin-right:3px"><path d="M9 17H7A5 5 0 0 1 7 7h2"/><path d="M15 7h2a5 5 0 1 1 0 10h-2"/><line x1="8" x2="16" y1="12" y2="12"/></svg>';

type Inspect = { start: number } | { adding: true };

/**
 * Words with merge fields and links shown as chips: {{first_name|there}} reads "First name or
 * “there”", [Book a call](https://…) reads as the link (a button when it's alone on its line).
 * Click a chip to change it. The value is the same text format as before (what sends, checks and
 * previews read); "Edit as text" shows it as it is.
 */
export function TokenEditor({
  id,
  label,
  labelClassName = "text-sm font-semibold",
  value,
  onChange,
  fields,
  links = false,
  multiline = true,
  rows = 6,
  placeholder,
  describedBy,
}: {
  id: string;
  label: string;
  labelClassName?: string;
  value: string;
  onChange: (value: string) => void;
  fields: TokenField[];
  /** [words](address) as link chips (emails). */
  links?: boolean;
  /** One line (a subject): Enter does nothing, pasted lines join. */
  multiline?: boolean;
  rows?: number;
  placeholder?: string;
  describedBy?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const emitted = useRef<string | null>(null); // the value this editor last sent up: no redraw for that
  const sel = useRef<{ start: number; end: number } | null>(null);
  const caretAfter = useRef<number | null>(null);
  // A field was picked from "Insert a field": the menu gives the focus back to the words, not its button.
  const picked = useRef(false);
  const [asText, setAsText] = useState(false);
  const [inspect, setInspect] = useState<Inspect | null>(null);
  const [redraw, setRedraw] = useState(0);
  const parts = tokenize(value, { links });
  const known = new Set(fields.map((f) => canonicalField(f.key)));
  // The chip being changed; if it was deleted (or typed over) there's nothing to change any more.
  const pickedStart = inspect && "start" in inspect ? inspect.start : null;
  const chosen = pickedStart === null ? null : parts.find((p) => p.type !== "text" && p.start === pickedStart) ?? null;
  const selectedStart = chosen ? pickedStart : null;

  // Draw the chips from the value (not while it's the value this editor just typed: the caret stays put).
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || asText) return;
    const focused = document.activeElement === el;
    const keep = caretAfter.current ?? (focused ? sel.current?.end ?? null : null);
    if (emitted.current === value && caretAfter.current === null && el.dataset.drawn === String(redraw) && el.dataset.sel === String(selectedStart)) return;
    el.replaceChildren(...draw(tokenize(value, { links }), known, selectedStart));
    // A last empty line needs a second newline to show.
    if (value.endsWith("\n")) el.append(document.createTextNode("\n"));
    el.dataset.drawn = String(redraw);
    el.dataset.sel = String(selectedStart);
    el.dataset.empty = String(value.length === 0);
    emitted.current = value;
    if (keep !== null && (focused || caretAfter.current !== null)) {
      el.focus();
      setCaret(el, Math.min(keep, value.length));
    }
    caretAfter.current = null;
    // `known` is derived from `fields`; redraws follow the value, the chosen chip and blur.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, links, selectedStart, redraw, asText]);

  // Where the caret is, in the text's own positions (so the field menu inserts there after focus moves).
  useEffect(() => {
    const track = () => {
      const el = root.current;
      if (!el) return;
      const at = caretOffsets(el);
      if (at) sel.current = at;
    };
    document.addEventListener("selectionchange", track);
    return () => document.removeEventListener("selectionchange", track);
  }, []);

  const emit = useCallback(
    (next: string) => {
      emitted.current = next;
      if (root.current) root.current.dataset.empty = String(next.length === 0);
      onChange(next);
    },
    [onChange],
  );

  const readDom = () => {
    const el = root.current!;
    let v = serialize(el);
    if (v.endsWith("\n")) v = v.slice(0, -1); // the browser's own extra newline after a last empty line
    if (!multiline) v = v.replace(/\n/g, " ");
    return v;
  };

  /** Puts `text` where the caret was (or at the end), then the caret after it. */
  /**
   * The words take the focus again, the caret at `at` (or where it was): after the field menu closes
   * (it keeps the focus while it fades out, then lets go to the page) and after an inspector's Done
   * (its button is gone). Only when nothing else has the focus by then.
   */
  const focusWords = (at?: number, fromMenu = false) => {
    if (asText) return void textArea.current?.focus();
    const el = root.current;
    // Already in the words (a change put the caret there) or somewhere else on purpose: left alone.
    // The menu still holds the focus as it hands it over, so it always gives it to the words.
    const active = document.activeElement;
    if (!el || (!fromMenu && active && active !== document.body)) return;
    el.focus();
    const end = at ?? sel.current?.end;
    if (end != null) setCaret(el, end);
  };
  const closeInspect = (at?: number) => {
    setInspect(null);
    requestAnimationFrame(() => focusWords(at));
  };

  const insertAt = (text: string) => {
    if (asText) {
      // "Edit as text": the textarea's own caret.
      const ta = textArea.current;
      const start = ta?.selectionStart ?? value.length;
      const end = ta?.selectionEnd ?? value.length;
      onChange(value.slice(0, start) + text + value.slice(end));
      requestAnimationFrame(() => {
        ta?.focus();
        ta?.setSelectionRange(start + text.length, start + text.length);
      });
      return;
    }
    const at = sel.current && sel.current.end <= value.length ? sel.current : { start: value.length, end: value.length };
    const next = value.slice(0, at.start) + text + value.slice(at.end);
    caretAfter.current = at.start + text.length;
    sel.current = { start: caretAfter.current, end: caretAfter.current };
    emitted.current = null;
    onChange(next);
  };

  const replaceSlice = (start: number, end: number, text: string) => {
    emitted.current = null;
    onChange(value.slice(0, start) + text + value.slice(end));
  };

  const linkFields = fields.filter((f) => f.asLink);
  const labelId = `${id}-label`;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-end justify-between gap-x-2 gap-y-1">
        {asText ? (
          <label id={labelId} htmlFor={id} className={labelClassName}>
            {label}
          </label>
        ) : (
          <span id={labelId} className={labelClassName} onClick={() => root.current?.focus()}>
            {label}
          </span>
        )}
        <div className="flex flex-wrap items-center gap-0.5">
          {fields.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="sm" className="h-8 px-2 text-xs">
                  <TextCursorInput aria-hidden />
                  Insert a field
                  {!multiline && <span className="sr-only"> into the {label.toLowerCase()}</span>}
                </Button>
              </DropdownMenuTrigger>
              {/* Focus goes back to the words (where the field went), not to this button; closed without a pick, to the button. */}
              <DropdownMenuContent
                align="end"
                className="max-h-80 w-64 overflow-y-auto"
                onCloseAutoFocus={(e) => {
                  if (!picked.current) return;
                  picked.current = false;
                  e.preventDefault();
                  focusWords(undefined, true);
                }}
              >
                <DropdownMenuLabel className="text-xs text-muted-foreground">Filled in for each lead</DropdownMenuLabel>
                {fields.map((f) => (
                  <DropdownMenuItem
                    key={f.key}
                    onSelect={() => {
                      picked.current = true;
                      insertAt(fieldToken(f.key, f.fallback ?? null));
                    }}
                  >
                    {f.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {links && !asText && (
            <Button type="button" variant="ghost" size="sm" className="h-8 px-2 text-xs" aria-expanded={!!inspect && "adding" in inspect} onClick={() => setInspect({ adding: true })}>
              <Link2 aria-hidden />
              Add a link
            </Button>
          )}
          {multiline && (
            <Button type="button" variant="ghost" size="sm" className="h-8 px-2 text-xs" aria-pressed={asText} onClick={() => (setInspect(null), setAsText((v) => !v))}>
              <Code aria-hidden />
              {asText ? "Show as chips" : "Edit as text"}
            </Button>
          )}
        </div>
      </div>

      {asText ? (
        <Textarea ref={textArea} id={id} value={value} rows={rows} aria-describedby={describedBy} onChange={(e) => onChange(e.target.value)} className="font-mono text-[13px]" />
      ) : (
        <div
          ref={root}
          id={id}
          role="textbox"
          aria-multiline={multiline}
          aria-labelledby={labelId}
          aria-describedby={describedBy}
          contentEditable
          suppressContentEditableWarning
          spellCheck
          data-placeholder={placeholder}
          style={multiline ? { minHeight: `${Math.max(rows, 2) * 1.5 + 1}rem` } : undefined}
          className={cn(
            "w-full max-h-[32rem] overflow-y-auto rounded-lg border border-input bg-transparent px-2.5 py-2 text-base leading-[1.6] break-words whitespace-pre-wrap transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30",
            "data-[empty=true]:before:pointer-events-none data-[empty=true]:before:text-muted-foreground data-[empty=true]:before:content-[attr(data-placeholder)]",
            !multiline && "min-h-9 py-1.5",
          )}
          onInput={() => emit(readDom())}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (multiline) document.execCommand("insertLineBreak");
            } else if (e.key === "Escape" && inspect) {
              setInspect(null);
            }
          }}
          onPaste={(e) => {
            e.preventDefault();
            const text = e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
            pastePlain(multiline ? text : text.replace(/\s*\n\s*/g, " "));
          }}
          onCopy={(e) => copySelection(e)}
          onCut={(e) => {
            if (copySelection(e)) document.execCommand("delete");
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => e.preventDefault()}
          onClick={(e) => {
            const chip = (e.target as HTMLElement).closest<HTMLElement>("[data-raw]");
            if (!chip || !root.current) return;
            setInspect({ start: offsetBefore(root.current, chip) });
          }}
          onBlur={() => setRedraw((n) => n + 1)}
        />
      )}

      {inspect && !asText && "adding" in inspect && (
        <LinkInspector
          key="new"
          words=""
          href=""
          linkFields={linkFields}
          onDone={(words, href) => {
            closeInspect();
            if (words.trim() && href.trim()) insertAt(linkToken(words, href));
          }}
          onCancel={() => closeInspect()}
          adding
        />
      )}
      {chosen?.type === "field" && (
        <FieldInspector
          key={chosen.start}
          segment={chosen}
          label={fields.find((f) => canonicalField(f.key) === canonicalField(chosen.key))?.label ?? null}
          onChange={(fallback) => replaceSlice(chosen.start, chosen.end, fieldToken(chosen.key, fallback))}
          onRemove={() => (closeInspect(chosen.start), replaceSlice(chosen.start, chosen.end, ""))}
          onDone={() => closeInspect(chosen.end)}
        />
      )}
      {chosen?.type === "link" && (
        <LinkInspector
          key={chosen.start}
          words={chosen.words}
          href={chosen.href}
          linkFields={linkFields}
          onDone={(words, href) => {
            if (!words.trim() || !href.trim()) return closeInspect(chosen.end);
            // The caret goes after the link as it is now (its words or address may be longer or shorter).
            const token = linkToken(words, href);
            closeInspect(chosen.start + token.length);
            replaceSlice(chosen.start, chosen.end, token);
          }}
          onRemove={() => (closeInspect(chosen.start), replaceSlice(chosen.start, chosen.end, chosen.words))}
          onCancel={() => closeInspect(chosen.end)}
        />
      )}
    </div>
  );

  function pastePlain(text: string) {
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      if (line) document.execCommand("insertText", false, line);
      if (i < lines.length - 1) document.execCommand("insertLineBreak");
    });
  }

  /** Copies (or cuts) the chosen words with fields and links in their text form. */
  function copySelection(e: React.ClipboardEvent): boolean {
    const s = getSelection();
    if (!s || s.rangeCount === 0 || s.isCollapsed) return false;
    e.preventDefault();
    e.clipboardData.setData("text/plain", serialize(s.getRangeAt(0).cloneContents()));
    return true;
  }
}

function FieldInspector({
  segment,
  label,
  onChange,
  onRemove,
  onDone,
}: {
  segment: Extract<Segment, { type: "field" }>;
  label: string | null;
  onChange: (fallback: string | null) => void;
  onRemove: () => void;
  onDone: () => void;
}) {
  // The choice is kept here: emptying the words on the way to new ones is still "write these words"
  // (the field keeps its last words until there are new ones), never a switch to "Leave it out".
  const [mode, setMode] = useState<"stop" | "omit" | "words">(segment.fallback === null ? "stop" : segment.fallback === "" ? "omit" : "words");
  const [words, setWords] = useState(segment.fallback ?? "");
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => first.current?.focus(), []);
  const name = chipName(segment.key);
  return (
    <div role="group" aria-label={`The field ${name ?? segment.key}`} className="grid gap-3 rounded-xl border bg-muted/40 p-3 text-sm">
      <p className="font-semibold">
        {label ?? (name ? `${name}` : `{{${segment.key}}}`)}
        {!label && !name && <span className="ml-2 text-xs font-semibold text-bad">Spiral OS doesn&apos;t know this field</span>}
      </p>
      <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold">
        If it&apos;s blank for a lead
        <select
          ref={first}
          value={mode}
          onChange={(e) => {
            const m = e.target.value as typeof mode;
            setMode(m);
            onChange(m === "stop" ? null : m === "omit" ? "" : words.trim() ? words : "there");
            if (m === "words" && !words.trim()) setWords("there");
          }}
          className="h-9 w-full rounded-md border border-input bg-card px-2.5 text-sm font-normal"
        >
          <option value="words">Write these words instead</option>
          <option value="omit">Leave it out</option>
          <option value="stop">Don&apos;t send it</option>
        </select>
      </label>
      {mode === "words" && (
        <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold">
          Instead
          <Input
            value={words}
            maxLength={60}
            onChange={(e) => {
              setWords(e.target.value);
              if (e.target.value.trim()) onChange(e.target.value);
            }}
            onBlur={() => {
              if (!words.trim()) setWords(segment.fallback || "there");
            }}
            className="h-9 font-normal"
          />
        </label>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onRemove}>
          Remove
        </Button>
        <Button type="button" size="sm" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

function LinkInspector({
  words: initialWords,
  href: initialHref,
  linkFields,
  adding = false,
  onDone,
  onRemove,
  onCancel,
}: {
  words: string;
  href: string;
  linkFields: TokenField[];
  adding?: boolean;
  onDone: (words: string, href: string) => void;
  onRemove?: () => void;
  onCancel: () => void;
}) {
  const fieldOf = (h: string) => /^\{\{\s*([a-zA-Z_.]+)/.exec(h)?.[1]?.toLowerCase() ?? null;
  const [words, setWords] = useState(initialWords);
  const [target, setTarget] = useState<string>(fieldOf(initialHref) ?? "web");
  const [url, setUrl] = useState(fieldOf(initialHref) ? "" : initialHref);
  const wordsRef = useRef<HTMLInputElement>(null);
  useEffect(() => wordsRef.current?.focus(), []);
  const field = linkFields.find((f) => f.key === target);
  const href = target === "web" ? url.trim() : field ? fieldToken(field.key, field.fallback ?? null) : initialHref;
  const valid = words.trim() !== "" && (target !== "web" || /^(https?:\/\/|mailto:)\S+$/.test(url.trim()));
  return (
    <div
      role="group"
      aria-label={adding ? "Add a link" : "The link"}
      className="grid gap-3 rounded-xl border bg-muted/40 p-3 text-sm"
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel();
      }}
    >
      <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold">
        Words
        <Input ref={wordsRef} value={words} maxLength={160} onChange={(e) => setWords(e.target.value)} placeholder="Book a call" className="h-9 font-normal" />
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold">
        Goes to
        <select value={target} onChange={(e) => setTarget(e.target.value)} className="h-9 w-full rounded-md border border-input bg-card px-2.5 text-sm font-normal">
          <option value="web">A web address</option>
          {linkFields.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
          {target !== "web" && !field && <option value={target}>{`{{${target}}}`}</option>}
        </select>
      </label>
      {target === "web" && (
        <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold">
          Address
          <Input value={url} type="url" inputMode="url" onChange={(e) => setUrl(e.target.value)} placeholder="https://spiralny.com/…" className="h-9 font-normal" />
        </label>
      )}
      <p className="text-xs text-muted-foreground">Alone on its own line, a link shows as a button.</p>
      <div className="flex flex-wrap justify-end gap-2">
        {onRemove && (
          <Button type="button" size="sm" variant="ghost" onClick={onRemove}>
            Remove the link
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" size="sm" disabled={!valid} onClick={() => onDone(words, href)}>
          {adding ? "Add it" : "Done"}
        </Button>
      </div>
    </div>
  );
}

// ---- the editor's own DOM ------------------------------------------------------------------------

function draw(parts: Segment[], known: Set<string>, selectedStart: number | null): Node[] {
  return parts.map((p) => {
    if (p.type === "text") return document.createTextNode(p.text);
    const chip = document.createElement("span");
    chip.contentEditable = "false";
    chip.dataset.raw = p.raw;
    chip.dataset.start = String(p.start);
    const selected = p.start === selectedStart;
    if (p.type === "field") {
      const name = chipName(p.key);
      const ok = name !== null && known.has(canonicalField(p.key));
      chip.className = cn(ok ? CHIP : CHIP_BAD, selected && SELECTED);
      chip.title = ok ? "Click to change" : "Spiral OS doesn't know this field: click to change or remove it";
      chip.append(document.createTextNode(ok ? name : `{{${p.key}}}`));
      if (ok && p.fallback !== null) {
        const fb = document.createElement("span");
        fb.className = MUTED;
        fb.textContent = p.fallback === "" ? " or nothing" : ` or “${p.fallback}”`;
        chip.append(fb);
      }
      return chip;
    }
    chip.className = cn(p.ownLine ? BUTTON : LINK, selected && SELECTED, "rounded-sm");
    chip.title = `${p.ownLine ? "A button to " : "Goes to "}${p.href.startsWith("{{") ? chipName(/^\{\{\s*([a-zA-Z_.]+)/.exec(p.href)?.[1] ?? "") ?? p.href : p.href}`;
    if (!p.ownLine) chip.insertAdjacentHTML("afterbegin", LINK_ICON);
    chip.append(document.createTextNode(p.words));
    return chip;
  });
}

/** The editor's DOM (or a copied piece of it) back to text: chips are their raw form, line breaks are "\n". */
function serialize(root: Node): string {
  let out = "";
  const walk = (node: Node) => {
    node.childNodes.forEach((n) => {
      if (n.nodeType === Node.TEXT_NODE) out += (n as Text).data;
      else if (n instanceof HTMLElement) {
        if (n.dataset.raw !== undefined) out += n.dataset.raw;
        else if (n.tagName === "BR") {
          // A <br> alone inside a line of its own is the browser's placeholder for an empty line.
          if (!(n.parentNode !== root && n.parentNode?.childNodes.length === 1)) out += "\n";
        } else {
          if (/^(DIV|P|LI|H\d)$/.test(n.tagName) && out && !out.endsWith("\n")) out += "\n";
          walk(n);
        }
      }
    });
  };
  walk(root);
  return out.replace(/​/g, "");
}

/** How much text comes before `node` (a chip), in the value's own positions. */
function offsetBefore(root: HTMLElement, node: Node): number {
  const r = document.createRange();
  r.selectNodeContents(root);
  r.setEndBefore(node);
  return serialize(r.cloneContents()).length;
}

function caretOffsets(root: HTMLElement): { start: number; end: number } | null {
  const s = getSelection();
  if (!s || s.rangeCount === 0) return null;
  const r = s.getRangeAt(0);
  if (!root.contains(r.startContainer) || !root.contains(r.endContainer)) return null;
  const pre = document.createRange();
  pre.selectNodeContents(root);
  pre.setEnd(r.startContainer, r.startOffset);
  const start = serialize(pre.cloneContents()).length;
  pre.setEnd(r.endContainer, r.endOffset);
  return { start, end: serialize(pre.cloneContents()).length };
}

/** Puts the caret at a position in the value (after a chip if it lands inside one). */
function setCaret(root: HTMLElement, offset: number) {
  let acc = 0;
  let place: [Node, number] | null = null;
  const walk = (node: Node) => {
    for (const [i, n] of [...node.childNodes].entries()) {
      if (place) return;
      if (n.nodeType === Node.TEXT_NODE) {
        const len = (n as Text).data.length;
        if (acc + len >= offset) {
          place = [n, offset - acc];
          return;
        }
        acc += len;
      } else if (n instanceof HTMLElement && n.dataset.raw !== undefined) {
        acc += n.dataset.raw.length;
        if (acc >= offset) place = [node, i + 1];
      } else if (n instanceof HTMLElement && n.tagName === "BR") {
        acc += 1;
        if (acc >= offset) place = [node, i + 1];
      } else walk(n);
    }
  };
  walk(root);
  const [at, off]: [Node, number] = (place as [Node, number] | null) ?? [root, root.childNodes.length];
  const r = document.createRange();
  r.setStart(at, off);
  r.collapse(true);
  const s = getSelection();
  s?.removeAllRanges();
  s?.addRange(r);
}
