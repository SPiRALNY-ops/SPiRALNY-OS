"use client";

import { RotateCcw } from "lucide-react";
import { restoreLead } from "@/app/(os)/leads/actions";
import { Button } from "@/components/ui/button";
import { useLeadAction } from "../use-lead-action";

export function RestoreLead({ id }: { id: string }) {
  const { pending, run } = useLeadAction();
  return (
    <Button className="self-start" disabled={pending} onClick={() => run(() => restoreLead({ id }))}>
      <RotateCcw aria-hidden />
      Put them back on the board
    </Button>
  );
}
