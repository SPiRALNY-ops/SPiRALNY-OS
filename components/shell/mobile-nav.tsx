"use client";

import { useRef, useState } from "react";
import Image from "next/image";
import { Menu } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { NavLinks } from "./nav-links";
import { QuickFindButton } from "./quick-find";

/** Phone menu: the same charcoal sidebar, sliding in from the left. */
export function MobileNav({ footer, nav }: { footer: React.ReactNode; nav?: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  // Find opens as the menu closes: the focus stays in Find, never handed back to "Open menu" behind it.
  const toFind = useRef(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Open menu"
          className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
        >
          <Menu className="size-5" />
        </Button>
      </SheetTrigger>
      {/* The close × is a 40px target (the sheet's own button, sized up here). */}
      <SheetContent
        side="left"
        className="flex w-[288px] flex-col gap-0 border-sidebar-border bg-sidebar p-0 text-sidebar-foreground [&>button]:top-3 [&>button]:right-3 [&>button]:inline-flex [&>button]:size-10 [&>button]:items-center [&>button]:justify-center [&>button]:rounded-full [&>button]:text-sidebar-muted [&>button>svg]:size-5"
        onCloseAutoFocus={(e) => {
          if (toFind.current) e.preventDefault();
          toFind.current = false;
        }}
      >
        <SheetHeader className="border-b border-sidebar-border px-5 py-5">
          <SheetTitle className="sr-only">Spiral OS menu</SheetTitle>
          <SheetDescription className="sr-only">Go to a Spiral OS tool</SheetDescription>
          <Image src="/brand/spiralny-logo@2x.png" alt="SPiRALNY Real Estate" width={156} height={53} style={{ width: 156, height: 53, objectFit: "contain" }} />
        </SheetHeader>
        {/* Following any link in the menu closes it. The nav takes the room left under Find (not the
            whole box), so Settings at its foot is never pushed below the scroll edge. */}
        <div className="flex flex-1 flex-col overflow-y-auto px-3 py-4 [&>nav]:h-auto [&>nav]:flex-1" onClickCapture={(e) => (e.target as Element).closest("a") && setOpen(false)}>
          <div
            className="pb-3"
            onClickCapture={() => {
              toFind.current = true;
              setOpen(false);
            }}
          >
            <QuickFindButton />
          </div>
          {nav ?? <NavLinks />}
        </div>
        <div className="border-t border-sidebar-border px-4 py-3">{footer}</div>
      </SheetContent>
    </Sheet>
  );
}
