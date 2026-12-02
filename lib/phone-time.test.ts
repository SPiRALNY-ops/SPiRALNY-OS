import { describe, expect, it } from "vitest";
import { formatE164, isAutomatedSender, isE164, toE164, toStoredPhone } from "./phone";
import { addDaysTo, addWallDays, clockLabel, wallTime, zonedInstant } from "./time";

const NY = "America/New_York";

describe("phone numbers", () => {
  it("turns every way a US number is written into one E.164 number", () => {
    for (const v of ["9175550134", "(917) 555-0134", "917.555.0134", "+1 917 555 0134", "1-917-555-0134", " +19175550134 "]) {
      expect(toE164(v)).toBe("+19175550134");
    }
  });

  it("refuses what can't be a real number", () => {
    for (const v of [null, undefined, "", "12", "555-0134", "0175550134", "9171550134", "19171550134", "+0 44 7911", "1234567890123456"]) {
      expect(toE164(v)).toBeNull();
    }
  });

  it("keeps international numbers only when they carry their country code", () => {
    expect(toE164("+44 7911 123456")).toBe("+447911123456");
    expect(toE164("0044 7911 123456")).toBe("+447911123456");
    expect(toE164("447911123456")).toBeNull(); // no +: could be anything
    expect(toE164("+1 555")).toBeNull(); // +1 must be a full US number
  });

  it("round-trips with the stored digits", () => {
    expect(toStoredPhone("+19175550134")).toBe("9175550134");
    expect(toStoredPhone("+447911123456")).toBe("447911123456");
    expect(toE164(toStoredPhone("+19175550134"))).toBe("+19175550134");
  });

  it("checks and formats E.164", () => {
    expect(isE164("+19175550134")).toBe(true);
    expect(isE164("9175550134")).toBe(false);
    expect(isE164("+0175550134")).toBe(false);
    expect(formatE164("+19175550134")).toBe("(917) 555-0134");
    expect(formatE164("+447911123456")).toBe("+447911123456");
  });

  it("knows short codes and toll-free numbers are machines", () => {
    expect(isAutomatedSender("72345")).toBe(true);
    expect(isAutomatedSender("+18557186049")).toBe(true);
    expect(isAutomatedSender("+18003334444")).toBe(true);
    expect(isAutomatedSender("+19175550134")).toBe(false);
    expect(isAutomatedSender("+447911123456")).toBe(false);
  });
});

describe("wall-clock time in New York", () => {
  it("reads the day, hour and minute in the time zone", () => {
    expect(wallTime(NY, new Date("2026-12-02T03:30:00Z"))).toEqual({ day: "2026-12-01", hour: 22, minute: 30 });
    expect(wallTime(NY, new Date("2026-07-01T04:00:00Z"))).toEqual({ day: "2026-07-01", hour: 0, minute: 0 });
  });

  it("finds the instant for a wall-clock time in winter and summer", () => {
    expect(zonedInstant("2026-12-02", 9, 0, NY).toISOString()).toBe("2026-12-02T14:00:00.000Z");
    expect(zonedInstant("2026-07-01", 9, 0, NY).toISOString()).toBe("2026-07-01T13:00:00.000Z");
    expect(zonedInstant("2026-07-01", 0, 0, NY).toISOString()).toBe("2026-07-01T04:00:00.000Z");
  });

  it("handles the spring-forward gap and the autumn overlap", () => {
    // 2027-03-14: 2:00 AM jumps to 3:00 AM. 2:30 doesn't exist: the same distance past the jump.
    expect(zonedInstant("2027-03-14", 2, 30, NY).toISOString()).toBe("2027-03-14T07:30:00.000Z");
    expect(wallTime(NY, zonedInstant("2027-03-14", 2, 30, NY))).toEqual({ day: "2027-03-14", hour: 3, minute: 30 });
    // Either side of the jump is exact.
    expect(zonedInstant("2027-03-14", 1, 59, NY).toISOString()).toBe("2027-03-14T06:59:00.000Z");
    expect(zonedInstant("2027-03-14", 3, 0, NY).toISOString()).toBe("2027-03-14T07:00:00.000Z");
    // 2026-11-01: 1:30 AM happens twice; the first one (EDT).
    expect(zonedInstant("2026-11-01", 1, 30, NY).toISOString()).toBe("2026-11-01T05:30:00.000Z");
  });

  it("keeps the same clock time across a clock change when adding days", () => {
    const sat10am = zonedInstant("2026-10-31", 10, 0, NY);
    expect(wallTime(NY, addWallDays(sat10am, 2, NY))).toEqual({ day: "2026-11-02", hour: 10, minute: 0 });
    // 49 hours later, not 48: the clocks went back an hour.
    expect(addWallDays(sat10am, 2, NY).getTime() - sat10am.getTime()).toBe(49 * 3_600_000);
    const spring = zonedInstant("2027-03-13", 10, 0, NY);
    expect(addWallDays(spring, 1, NY).getTime() - spring.getTime()).toBe(23 * 3_600_000);
  });

  it("adds calendar days across months and years", () => {
    expect(addDaysTo("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysTo("2028-03-01", -1)).toBe("2028-02-29");
  });

  it("words a clock time", () => {
    expect(clockLabel(new Date("2026-12-02T20:05:00Z"), NY)).toBe("3:05 PM");
  });
});
