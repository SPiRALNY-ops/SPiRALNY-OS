/** A Settings chapter: a heading with the orange rule, one plain sentence, then its content. */
export function Section({ id, title, intro, children }: { id: string; title: string; intro: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4">
      <div>
        <h2 id={id} className="brand-underline text-xl font-bold">
          {title}
        </h2>
        <p className="mt-3 max-w-2xl text-sm text-muted-foreground">{intro}</p>
      </div>
      {children}
    </section>
  );
}

export const fieldLabel = "text-sm font-semibold";
export const hint = "text-xs text-muted-foreground";
