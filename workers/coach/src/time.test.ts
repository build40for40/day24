import { describe, expect, it } from "vitest";
import { addDays, isDate, londonDate, londonTime, longDay, shortDay, weekDates, weekdayOf, weekStartOf } from "./time";

describe("London time", () => {
  it("reads the date and time in London, through both clock changes", () => {
    expect(londonDate("2026-12-03T14:05:00Z")).toBe("2026-12-03");
    expect(londonTime("2026-12-03T14:05:00Z")).toBe("14:05");
    expect(londonDate("2026-07-01T23:30:00Z")).toBe("2026-07-02");
    expect(londonTime("2026-07-01T23:30:00Z")).toBe("00:30");
    expect(londonDate(new Date("2026-03-29T00:59:00Z"))).toBe("2026-03-29");
    expect(londonTime(new Date("2026-03-29T01:00:00Z"))).toBe("02:00");
  });

  it("writes days out long and short", () => {
    expect(longDay("2026-12-03")).toBe("Thursday 3 December 2026");
    expect(shortDay("2026-12-03")).toBe("Thu 3 Dec");
    expect(shortDay("2026-09-27")).toBe("Sun 27 Sep");
  });
});

describe("calendar maths", () => {
  it("knows a real date from a fake one", () => {
    expect(isDate("2028-02-29")).toBe(true);
    expect(isDate("2026-02-29")).toBe(false);
    expect(isDate("2026-13-01")).toBe(false);
    expect(isDate("2026-12-3")).toBe(false);
    expect(isDate("next friday")).toBe(false);
  });

  it("adds days across months, years and clock changes", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
    expect(addDays("2026-11-02", -3)).toBe("2026-10-30");
  });

  it("starts weeks on Monday", () => {
    expect(weekStartOf("2026-12-03")).toBe("2026-11-30");
    expect(weekStartOf("2026-11-30")).toBe("2026-11-30");
    expect(weekStartOf("2026-12-06")).toBe("2026-11-30");
    expect(weekDates("2026-11-30")).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
    expect(weekdayOf("2026-12-03")).toBe("thu");
    expect(weekdayOf("2026-12-06")).toBe("sun");
  });
});
