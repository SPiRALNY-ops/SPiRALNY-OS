"use client";

import { useState } from "react";
import { panelId, tabId, UnderlineTabs } from "@/components/ui/underline-tabs";

export type ActivityTab = { key: string; label: string; count?: number; content: React.ReactNode };

/**
 * The right column of a lead: Tasks, Notes and History always; Meetings, Files and Automations only
 * when there's something to show. Every panel stays on the page (hidden until chosen), so a half-
 * written note survives switching tabs.
 */
export function ActivityTabs({ personId, tabs }: { personId: string; tabs: ActivityTab[] }) {
  const [chosen, setValue] = useState(tabs[0]?.key ?? "tasks");
  // A tab can go (the last automation stopped): then the first one shows.
  const value = tabs.some((t) => t.key === chosen) ? chosen : (tabs[0]?.key ?? "tasks");
  const base = `activity-${personId}`;
  return (
    <div className="flex flex-col">
      <UnderlineTabs
        label="Tasks, notes and history"
        base={base}
        size="sm"
        className="sticky top-0 z-10 rounded-t-2xl bg-card px-4 pt-1"
        value={value}
        onChange={setValue}
        tabs={tabs.map((t) => ({ key: t.key, label: t.label, count: t.count }))}
      />
      {tabs.map((t) => (
        <div key={t.key} role="tabpanel" id={panelId(base, t.key)} aria-labelledby={tabId(base, t.key)} hidden={t.key !== value} className="p-4">
          {t.content}
        </div>
      ))}
    </div>
  );
}
