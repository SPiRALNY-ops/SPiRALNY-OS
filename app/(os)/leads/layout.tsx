/**
 * The frame every Leads page shares. Static on purpose (it reads nothing about the visitor), so
 * it's part of the prerendered shell. `record` is the slot a lead opens into over the board
 * (@record/(.)[id]); on a direct visit to /leads/<id> it stays empty and the page shows the lead.
 */
export default function LeadsLayout({ children, record }: { children: React.ReactNode; record: React.ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6 lg:px-10 lg:py-10">
      <header className="mb-6">
        <h1 className="brand-underline text-[1.75rem] leading-tight font-bold tracking-tight sm:text-[2rem]">Leads</h1>
        <p className="mt-3 max-w-2xl text-muted-foreground">Every lead, and exactly where they stand.</p>
      </header>
      {children}
      {record}
    </div>
  );
}
