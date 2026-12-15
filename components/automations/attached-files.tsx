import { CircleAlert, FileText } from "lucide-react";
import { cn } from "@/lib/utils";

export type AttachedFile = { name: string; size?: string; missing?: boolean };

/**
 * The files an email carries, as the lead will see them attached: a file icon, the name, its size,
 * and, when it isn't uploaded yet, a warning in words (never colour alone).
 */
export function AttachedFiles({ files, className }: { files: AttachedFile[]; className?: string }) {
  if (!files.length) return null;
  return (
    <ul aria-label="Attached files" className={cn("flex flex-wrap gap-2", className)}>
      {files.map((f) => (
        <li key={f.name} className={cn("inline-flex max-w-full min-w-0 items-center gap-2 rounded-lg border bg-card px-2.5 py-1.5 text-sm", f.missing && "border-bad")}>
          {f.missing ? <CircleAlert aria-hidden className="size-4 shrink-0 text-bad" /> : <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
          <span className="min-w-0 truncate font-semibold" title={f.name}>
            {f.name}
          </span>
          {f.missing ? <span className="shrink-0 text-bad">not uploaded yet</span> : f.size && <span className="shrink-0 text-muted-foreground">{f.size}</span>}
        </li>
      ))}
    </ul>
  );
}
