/**
 * How the conversation reads, worked out apart from the components so it's tested on its own:
 * runs of automated messages fold into one line, and calls are worded by how they went.
 */
import type { ConversationMessage } from "./view";

/** This many automated emails or texts in a row fold into one line ("8 automated emails"). */
const FOLD_AT = 3;

/** Runs of automated messages in a row, folded; everything else on its own. */
export function groupAutomated(list: ConversationMessage[]): ConversationMessage[][] {
  const out: ConversationMessage[][] = [];
  for (const m of list) {
    const last = out.at(-1);
    if (m.automated && last?.[0].automated) last.push(m);
    else out.push([m]);
  }
  return out.flatMap((g) => (g[0].automated && g.length < FOLD_AT ? g.map((m) => [m]) : [g]));
}

/**
 * An email's words as the conversation shows them. Words read out of an email's HTML (HighLevel's
 * templates above all) keep the template's indentation, which `whitespace-pre-wrap` would draw as
 * ragged steps: each line starts at the margin, and more than one blank line in a row becomes one.
 */
export function emailWords(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^[ \t\u00a0]+|[ \t\u00a0]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** "2 min 5 s", "45 s". */
export function callLength(seconds: number | null): string | null {
  if (seconds === null || seconds <= 0) return null;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m ? `${m} min${s ? ` ${s} s` : ""}` : `${s} s`;
}

/** How a call went, in words: "Call, 2 min 5 s", "Missed call", "No answer". */
export function callLabel(m: Pick<ConversationMessage, "direction" | "call">): string {
  const len = callLength(m.call?.seconds ?? null);
  // A call through Spiral NY's number that's still going.
  if (!m.call?.result)
    switch (m.call?.state) {
      case "calling_you":
        return "Calling your phone…";
      case "calling_them":
        return "Calling them…";
      case "ringing":
        return "Ringing the team…";
      case "voicemail":
        return "Leaving a voicemail…";
    }
  switch (m.call?.result) {
    case "answered":
      return len ? `Call, ${len}` : "Call";
    case "no_answer":
      return m.direction === "in" ? "Missed call" : "No answer";
    case "busy":
      return m.direction === "in" ? "Missed call (busy)" : "Busy";
    case "voicemail":
      return m.direction === "in" ? "Missed call, went to voicemail" : "Left a voicemail";
    case "failed":
      return "Call didn't go through";
    case "canceled":
      return m.direction === "in" ? "Missed call (they hung up)" : "Call canceled";
    default:
      // No outcome on record (an imported call): at least which way it went.
      return `${m.direction === "in" ? "Incoming call" : "Outgoing call"}${len ? `, ${len}` : ""}`;
  }
}
