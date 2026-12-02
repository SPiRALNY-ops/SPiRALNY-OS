import Image from "next/image";
import { FileText } from "lucide-react";
import type { FileItem } from "@/lib/leads/types";

const size = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/**
 * Files kept on this lead: the professional photo from a Welcome form, other uploads. Pictures show
 * as thumbnails; every file opens or downloads from Spiral OS's own copy. Shown only when there are any.
 */
export function FilesPanel({ id, files }: { id: string; files: FileItem[] }) {
  if (!files.length) return null;
  return (
    <section aria-labelledby={`files-${id}`} className="flex flex-col gap-3">
      <h3 id={`files-${id}`} className="text-base font-bold">
        Files
      </h3>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {files.map((f) => (
          <li key={f.id}>
            <a
              href={`/api/leads/files/${f.id}${f.image ? "?view=1" : ""}`}
              target={f.image ? "_blank" : undefined}
              rel={f.image ? "noopener" : undefined}
              className="flex min-h-16 items-center gap-3 rounded-xl border bg-card p-2.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            >
              {f.image ? (
                <Image
                  src={`/api/leads/files/${f.id}?view=1`}
                  alt=""
                  width={48}
                  height={48}
                  unoptimized
                  className="size-12 shrink-0 rounded-lg border bg-muted object-cover"
                />
              ) : (
                <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-lg border bg-muted">
                  <FileText className="size-5 text-muted-foreground" />
                </span>
              )}
              <span className="min-w-0 text-sm">
                <span className="block truncate font-semibold">{f.name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {f.label ? `${f.label}, ` : ""}
                  {size(f.size)}
                </span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
