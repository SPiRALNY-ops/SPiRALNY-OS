/** How the conversation reads: automated runs fold, calls are worded by how they went. */
import { describe, expect, it } from "vitest";
import { callLabel, callLength, emailWords, groupAutomated } from "./conversation-format";
import type { ConversationMessage } from "./view";

const m = (id: string, automated: boolean): ConversationMessage => ({
  id,
  channel: "email",
  direction: automated ? "out" : "in",
  status: automated ? "delivered" : "received",
  statusLabel: "",
  tone: "ok",
  note: null,
  at: "",
  when: "",
  day: "",
  time: "",
  who: "",
  via: "highlevel",
  automated,
  call: null,
  subject: null,
  text: "",
  hasFullEmail: false,
  attachments: [],
  isAutoReply: false,
  unread: false,
  canResend: false,
  canCancel: false,
});

describe("the conversation", () => {
  it("folds three or more automated messages in a row, and leaves shorter runs and people's messages alone", () => {
    const list = [m("a1", true), m("a2", true), m("p1", false), m("a3", true), m("a4", true), m("a5", true), m("p2", false), m("a6", true)];
    expect(groupAutomated(list).map((g) => g.map((x) => x.id))).toEqual([["a1"], ["a2"], ["p1"], ["a3", "a4", "a5"], ["p2"], ["a6"]]);
    expect(groupAutomated([])).toEqual([]);
  });

  it("words calls by how they went, from whichever side", () => {
    expect(callLength(125)).toBe("2 min 5 s");
    expect(callLength(120)).toBe("2 min");
    expect(callLength(45)).toBe("45 s");
    expect(callLength(0)).toBeNull();
    const call = (direction: "in" | "out", result: NonNullable<ConversationMessage["call"]>["result"], seconds: number | null = null) =>
      callLabel({ direction, call: { seconds, result } });
    expect(call("in", "answered", 125)).toBe("Call, 2 min 5 s");
    expect(call("out", "answered")).toBe("Call");
    expect(call("in", "no_answer")).toBe("Missed call");
    expect(call("out", "no_answer")).toBe("No answer");
    expect(call("in", "voicemail")).toBe("Missed call, went to voicemail");
    expect(call("out", "voicemail")).toBe("Left a voicemail");
    expect(call("in", "busy")).toBe("Missed call (busy)");
    // A call through Spiral NY's number that's still going says where it is; its result wins once known.
    const live = (direction: "in" | "out", state: NonNullable<ConversationMessage["call"]>["state"]) => callLabel({ direction, call: { seconds: null, result: null, state } });
    expect(live("out", "calling_you")).toBe("Calling your phone…");
    expect(live("out", "calling_them")).toBe("Calling them…");
    expect(live("in", "ringing")).toBe("Ringing the team…");
    expect(live("in", "voicemail")).toBe("Leaving a voicemail…");
    expect(live("out", "ended")).toBe("Outgoing call");
    expect(callLabel({ direction: "in", call: { seconds: 95, result: null } })).toBe("Incoming call, 1 min 35 s");
    expect(callLabel({ direction: "in", call: { seconds: 0, result: "voicemail", state: "voicemail" } })).toBe("Missed call, went to voicemail");
    expect(call("out", "failed")).toBe("Call didn't go through");
    expect(call("in", "canceled")).toBe("Missed call (they hung up)");
    expect(call("out", null, 30)).toBe("Outgoing call, 30 s");
  });
});

describe("an email's words", () => {
  it("start each line at the margin, with at most one blank line between paragraphs", () => {
    const fromHighLevel = "\n      Hi Jane,\n\n\n\n      👉 DISCOVER MORE\r\n\t📅 Looking forward to it  \n\u00a0\n\n\n      The SPiRALNY team\n   ";
    expect(emailWords(fromHighLevel)).toBe("Hi Jane,\n\n👉 DISCOVER MORE\n📅 Looking forward to it\n\nThe SPiRALNY team");
  });

  it("leave plain words as they are", () => {
    expect(emailWords("Yes, let's talk Thursday.\nThanks,\nJane")).toBe("Yes, let's talk Thursday.\nThanks,\nJane");
    expect(emailWords("")).toBe("");
  });
});
