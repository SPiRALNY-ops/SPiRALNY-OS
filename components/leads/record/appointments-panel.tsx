import { CalendarClock, MapPin } from "lucide-react";
import type { AppointmentItem } from "@/lib/leads/types";
import { cn } from "@/lib/utils";

const STATUS: Record<AppointmentItem["status"], string> = {
  booked: "Booked",
  confirmed: "Confirmed",
  showed: "Met",
  no_show: "Missed",
  canceled: "Canceled",
};

const minutes = (m: number | null) => (m ? (m >= 60 && m % 60 === 0 ? `${m / 60} hour${m === 60 ? "" : "s"}` : `${m} minutes`) : null);

/**
 * Meetings with this lead: what's coming up first, then the past ones behind "Earlier meetings".
 * Copied from HighLevel's calendars for now (Marcel's Google Calendar later). Shown only when there are any.
 */
export function AppointmentsPanel({ id, appointments }: { id: string; appointments: AppointmentItem[] }) {
  if (!appointments.length) return null;
  const upcoming = appointments.filter((a) => a.upcoming).reverse(); // soonest first
  const past = appointments.filter((a) => !a.upcoming);
  const sources = [...new Set(appointments.map((a) => a.from).filter(Boolean))];
  return (
    <section aria-labelledby={`appointments-${id}`} className="flex flex-col gap-3">
      <h3 id={`appointments-${id}`} className="sr-only">
        Appointments
      </h3>
      {upcoming.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {upcoming.map((a) => (
            <li key={a.id} className="flex items-start gap-3 rounded-xl border bg-card p-3">
              <CalendarClock aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <Appointment a={a} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">Nothing coming up.</p>
      )}
      {past.length > 0 && (
        <details className="group">
          <summary className="inline-flex min-h-6 cursor-pointer list-none items-center text-sm font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
            <span className="group-open:hidden">
              Show {past.length} earlier {past.length === 1 ? "meeting" : "meetings"}
            </span>
            <span className="hidden group-open:inline">Hide earlier meetings</span>
          </summary>
          <ul className="mt-2 divide-y rounded-xl border bg-card">
            {past.map((a) => (
              <li key={a.id} className="px-3 py-2.5">
                <Appointment a={a} />
              </li>
            ))}
          </ul>
        </details>
      )}
      {sources.length > 0 && (
        <p className="text-xs text-muted-foreground">From {sources.map((s) => (s === "HighLevel" ? "HighLevel's calendar" : s)).join(" and ")}.</p>
      )}
    </section>
  );
}

function Appointment({ a }: { a: AppointmentItem }) {
  const length = minutes(a.minutes);
  const off = a.status === "canceled" || a.status === "no_show";
  return (
    <div className="min-w-0 flex-1 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className={cn("font-semibold break-words", off && "text-muted-foreground line-through decoration-1")}>{a.title}</p>
        <span className={cn("shrink-0 rounded-full border px-2 py-0.5 text-xs font-semibold", off && "border-dashed text-muted-foreground")}>{STATUS[a.status]}</span>
      </div>
      <p className="mt-0.5 text-muted-foreground">
        {a.when}
        {length ? `, ${length}` : ""}
        {a.calendar ? ` on ${a.calendar}` : ""}
      </p>
      {a.location && (
        <p className="mt-0.5 flex items-start gap-1 text-muted-foreground">
          <MapPin aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="break-words">{a.location}</span>
        </p>
      )}
      {a.notes && <p className="mt-1 break-words whitespace-pre-wrap">{a.notes}</p>}
    </div>
  );
}
