import { Fragment } from "react";
import { fieldName } from "@/lib/automations/describe";
import { tokenize } from "@/lib/tokens";

/** The chip a field wears in the words of a step: the editor's look, smaller and not clickable. */
const CHIP = "mx-px inline-block rounded-md border bg-muted px-1.5 align-baseline text-[0.86em] leading-[1.45] font-semibold text-foreground";

/**
 * A step in words (`describeStep`, a run's next step, a Try it line) with its merge fields drawn as
 * chips ("First name"), as the editor shows them, never as {{codes}} or "[first name]". What fills a
 * blank field is on the chip's hover.
 */
export function StepWords({ text }: { text: string }) {
  return (
    <>
      {tokenize(text, { links: false }).map((p) =>
        p.type === "field" ? (
          <span key={p.start} className={CHIP} title={p.fallback ? `Or “${p.fallback}” when it's blank` : p.fallback === "" ? "Left out when it's blank" : undefined}>
            {fieldName(p.key)}
          </span>
        ) : (
          <Fragment key={p.start}>{text.slice(p.start, p.end)}</Fragment>
        ),
      )}
    </>
  );
}
