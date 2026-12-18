"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, Info, Mail, Plus } from "lucide-react";
import { createNewsletterAction } from "@/app/(os)/settings/newsletter-actions";
import { useLeadAction } from "@/components/leads/use-lead-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NAME_MAX, type NewsletterStatus } from "@/lib/newsletters/rules";
import { cn } from "@/lib/utils";
import { Progress, SendingLink, SETTLED_IN_SENDING, SubjectWords } from "./newsletter-bits";
import { hint, Panel, Section } from "./section";

export type NewsletterListItem = {
  id: string;
  name: string;
  subject: string;
  status: NewsletterStatus;
  /** Where it's at, in words: "Goes out Tue, Dec 16, 9:00 AM", "Sent Dec 12", "Draft", with "Last saved today, 3:05 PM by Marcel." as its result. */
  when: string;
  /** How it went, in words (sent ones), or how far it's got (one going out). */
  result: string | null;
  /** 0–1 while it's going out. */
  progress: number | null;
};

const GROUPS: { key: string; title: string; has: NewsletterStatus[] }[] = [
  { key: "going", title: "Going out", has: ["sending", "scheduled"] },
  { key: "drafts", title: "Drafts", has: ["draft"] },
  { key: "sent", title: "Sent", has: ["sent", "stopped", "missed"] },
];

/**
 * Settings → Newsletters: one email to many leads. What's going out first, then drafts, then what was
 * sent with how it went; each row opens it. "New newsletter" names one, then opens it to write.
 */
export function NewslettersSection({ items, waiting, canSend }: { items: NewsletterListItem[]; waiting: string | null; canSend: boolean }) {
  const [creating, setCreating] = useState(false);
  const newButton = useRef<HTMLButtonElement>(null);
  /** Cancel or Escape: the focus goes back to "New newsletter". */
  const stopCreating = () => {
    setCreating(false);
    requestAnimationFrame(() => newButton.current?.focus());
  };
  return (
    <Section
      id="newsletters"
      title="Newsletters"
      intro={<>One email to many of the people in Leads, from info@, a few a minute.{canSend ? "" : " Anyone can write one; Marcel or OpsLabs sends it."}</>}
      info={
        <>
          A newsletter goes only to people on the Leads board who have an email and haven&apos;t opted out, one email per address,
          never to HighLevel&apos;s cold contacts. Each one carries Spiral NY&apos;s postal address and an unsubscribe link, as US law
          asks. It goes out at most 10 a minute and always leaves room in the mailbox&apos;s daily limit for replies and automations.
        </>
      }
      actions={
        !creating &&
        items.length > 0 && (
          <Button ref={newButton} variant="outline" onClick={() => setCreating(true)}>
            <Plus aria-hidden className="size-4" />
            New newsletter
          </Button>
        )
      }
    >
      {waiting && (
        <p className="flex items-start gap-2 rounded-xl border bg-card px-4 py-3 text-sm">
          <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>
            Newsletters wait for now: {waiting.charAt(0).toLowerCase() + waiting.slice(1)}
            {SETTLED_IN_SENDING.test(waiting) && <SendingLink />}
          </span>
        </p>
      )}
      {creating && <NewNewsletter onCancel={stopCreating} />}
      {items.length === 0 && !creating ? (
        <Panel>
          <div className="flex flex-col items-start gap-3 px-5 py-8">
            <Mail aria-hidden className="size-6 text-muted-foreground" />
            <div>
              <h3 className="font-bold">No newsletters yet</h3>
              <p className="mt-1 max-w-xl text-sm text-muted-foreground">
                Write one to tell the people in Leads what&apos;s new: an event, a change to the plans, an offer. You can send yourself a
                test first.
              </p>
            </div>
            <Button ref={newButton} variant="outline" onClick={() => setCreating(true)}>
              <Plus aria-hidden className="size-4" />
              New newsletter
            </Button>
          </div>
        </Panel>
      ) : (
        GROUPS.map((g) => {
          const rows = items.filter((i) => g.has.includes(i.status));
          if (!rows.length) return null;
          return (
            <Panel key={g.key} id={`newsletters-${g.key}`} title={g.title}>
              <ul>
                {rows.map((n) => (
                  <Row key={n.id} n={n} />
                ))}
              </ul>
            </Panel>
          );
        })
      )}
    </Section>
  );
}

function Row({ n }: { n: NewsletterListItem }) {
  return (
    <li className="group relative grid items-center gap-x-6 gap-y-1 border-b px-5 py-3.5 transition-colors last:rounded-b-2xl last:border-b-0 hover:bg-muted/40 sm:grid-cols-[minmax(0,1fr)_1rem] lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_1rem]">
      <div className="min-w-0">
        <h4 className="truncate text-sm font-semibold">
          <Link
            href={`/settings/newsletters/${n.id}`}
            className="after:absolute after:inset-0 after:rounded-[inherit] after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-ring"
          >
            {n.name}
          </Link>
        </h4>
        <p className="mt-0.5 truncate text-[13px] text-muted-foreground">
          <SubjectWords subject={n.subject} />
        </p>
        {/* Below lg, where it's at goes under the subject. */}
        <p className="mt-0.5 text-[13px] lg:hidden">
          <Where n={n} />
        </p>
      </div>
      <div className="hidden min-w-0 lg:block">
        <p className="text-[13px]">
          <Where n={n} />
        </p>
        {n.progress !== null && <Progress value={n.progress} label={`${n.name}: how far it has got`} />}
      </div>
      <ChevronRight aria-hidden className="hidden size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 sm:block" />
    </li>
  );
}

function Where({ n }: { n: NewsletterListItem }) {
  return (
    <>
      <span className={cn("font-semibold", n.status === "missed" || n.status === "stopped" ? "text-foreground" : "")}>{n.when}</span>
      {n.result && <span className="text-muted-foreground"> {n.result}</span>}
    </>
  );
}

function NewNewsletter({ onCancel }: { onCancel: () => void }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const { pending, run } = useLeadAction();
  return (
    <form
      aria-label="New newsletter"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => createNewsletterAction({ name }), { onOk: (r) => router.push(`/settings/newsletters/${r.id}`) });
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        onCancel();
      }}
      className="flex flex-col gap-4 rounded-2xl border bg-card p-4 sm:p-5"
    >
      <h3 className="font-bold">New newsletter</h3>
      <div className="flex max-w-xl flex-col gap-1.5">
        <label htmlFor="new-n-name" className="text-sm font-semibold">
          Name
        </label>
        <Input id="new-n-name" autoFocus value={name} maxLength={NAME_MAX} required onChange={(e) => setName(e.target.value)} placeholder="December news" />
        <p className={hint}>Only the team sees the name. The subject is what people see.</p>
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={pending || !name.trim()}>
          Create and open
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
