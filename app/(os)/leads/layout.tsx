/**
 * Every Leads page (the board or list, and each lead's own page) brings its own header, so the
 * frame adds nothing: a lead opens as a full page, never a panel over the board.
 */
export default function LeadsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
