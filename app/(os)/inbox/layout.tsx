/** The Inbox's frame: static (it reads nothing about the visitor), so it's part of the prerendered shell. */
export default function InboxLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6 lg:px-10 lg:py-10">
      <header className="mb-6">
        <h1 className="brand-underline text-[1.75rem] leading-tight font-bold tracking-tight sm:text-[2rem]">Inbox</h1>
        <p className="mt-3 max-w-2xl text-muted-foreground">Every email and text with your leads, in one place.</p>
      </header>
      {children}
    </div>
  );
}
