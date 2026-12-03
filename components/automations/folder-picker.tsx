"use client";

import { useState } from "react";
import { ChoiceSelect } from "@/components/ui/choice-select";
import { Input } from "@/components/ui/input";

const NEW = "__new_folder__";

/**
 * An automation's folder: one of the folders there are, none, or a new one typed in (so a typo
 * never quietly makes a second folder). `value` is the folder's name, or null.
 */
export function FolderPicker({ id, value, onChange, folders }: { id: string; value: string | null; onChange: (folder: string | null) => void; folders: string[] }) {
  const known = value === null || folders.includes(value);
  const [typing, setTyping] = useState(!known);
  return (
    <div className="flex flex-col gap-2">
      <ChoiceSelect
        id={id}
        value={typing ? NEW : (value ?? "")}
        onChange={(v) => {
          if (v === NEW) {
            setTyping(true);
            onChange("");
            return;
          }
          setTyping(false);
          onChange(v || null);
        }}
        choices={[
          { value: "", label: "No folder" },
          ...folders.map((f) => ({ value: f, label: f })),
          { value: NEW, label: "New folder…", separated: true },
        ]}
        className="sm:max-w-xs"
      />
      {typing && (
        <Input
          aria-label="New folder's name"
          autoFocus
          value={value ?? ""}
          maxLength={60}
          placeholder="The new folder's name"
          onChange={(e) => onChange(e.target.value.trim() ? e.target.value : "")}
          className="h-9 sm:max-w-xs"
        />
      )}
    </div>
  );
}
