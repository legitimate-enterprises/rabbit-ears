import { describe, expect, it } from "vitest";
import {
  anchorDate,
  describeWindow,
  longDate,
  range,
  season,
  shortDate,
  startOfDay,
  windowFor,
} from "./occasion-dates";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);
const christmas = { month: 12, day: 25, daysBefore: 40, daysAfter: 5 };
const nye = { dates: ["2025-12-31", "2026-12-31", "2027-12-31"], daysBefore: 10, daysAfter: 10 };

describe("anchorDate", () => {
  it("takes the occasion's own date in the year, and none in a year it has none", () => {
    expect(anchorDate({ dates: ["2026-11-26", "2027-11-25"] }, 2027)).toEqual(d(2027, 11, 25));
    expect(anchorDate({ dates: ["2026-11-26"] }, 2027)).toBeUndefined();
  });

  it("takes a fixed month and day, and no Feb 29 in a common year", () => {
    expect(anchorDate({ month: 10, day: 31 }, 2026)).toEqual(d(2026, 10, 31));
    expect(anchorDate({ month: 2, day: 29 }, 2028)).toEqual(d(2028, 2, 29));
    expect(anchorDate({ month: 2, day: 29 }, 2027)).toBeUndefined();
  });
});

describe("windowFor", () => {
  it("runs from daysBefore before the anchor through daysAfter after it", () => {
    expect(windowFor(christmas, 2026)).toEqual({
      anchor: d(2026, 12, 25),
      first: d(2026, 11, 15),
      last: d(2026, 12, 30),
    });
  });
});

describe("season", () => {
  it("is in season on the first and last day of the window, not the days around it", () => {
    expect(season(christmas, d(2026, 11, 14)).inSeason).toBe(false);
    expect(season(christmas, d(2026, 11, 15)).inSeason).toBe(true);
    expect(season(christmas, d(2026, 12, 30)).inSeason).toBe(true);
    expect(season(christmas, d(2026, 12, 31)).inSeason).toBe(false);
  });

  it("names the window it is in, else the next one to start", () => {
    expect(season(christmas, d(2026, 11, 22)).window?.first).toEqual(d(2026, 11, 15));
    const after = season(christmas, d(2026, 12, 31));
    expect(after.inSeason).toBe(false);
    expect(after.window?.first).toEqual(d(2027, 11, 15));
  });

  it("is in season on both sides of New Year for a fixed anchor", () => {
    const o = { month: 1, day: 5, daysBefore: 10, daysAfter: 10 };
    expect(season(o, d(2026, 12, 26)).inSeason).toBe(true);
    expect(season(o, d(2026, 12, 25)).inSeason).toBe(false);
    expect(season(o, d(2027, 1, 15)).inSeason).toBe(true);
    expect(season(o, d(2027, 1, 16)).inSeason).toBe(false);
    expect(season(o, d(2027, 1, 2)).window).toEqual({
      anchor: d(2027, 1, 5),
      first: d(2026, 12, 26),
      last: d(2027, 1, 15),
    });
  });

  it("is in season on both sides of New Year for dates of its own", () => {
    expect(season(nye, d(2026, 12, 25)).inSeason).toBe(true);
    // The window of the 2025 anchor, reaching into 2026.
    expect(season(nye, d(2026, 1, 10)).inSeason).toBe(true);
    expect(season(nye, d(2026, 1, 11)).inSeason).toBe(false);
    expect(season(nye, d(2027, 1, 10)).inSeason).toBe(true);
  });

  it("holds Feb 29 to leap years", () => {
    const o = { month: 2, day: 29, daysBefore: 2, daysAfter: 2 };
    expect(season(o, d(2028, 2, 28)).inSeason).toBe(true);
    expect(season(o, d(2028, 3, 2)).inSeason).toBe(true);
    expect(season(o, d(2027, 2, 28)).inSeason).toBe(false);
    expect(season(o, d(2027, 2, 28)).window?.anchor).toEqual(d(2028, 2, 29));
  });

  it("is not in season, and has no window, in a year its dates lack", () => {
    const o = { dates: ["2026-11-26"], daysBefore: 7, daysAfter: 1 };
    expect(season(o, d(2026, 11, 22))).toEqual({
      window: { anchor: d(2026, 11, 26), first: d(2026, 11, 19), last: d(2026, 11, 27) },
      inSeason: true,
    });
    expect(season(o, d(2027, 11, 22))).toEqual({ inSeason: false });
  });

  it("rolls to next year once this year's window has passed", () => {
    const o = { month: 1, day: 15, daysBefore: 14, daysAfter: 30 };
    const s = season(o, d(2026, 11, 22));
    expect(s.inSeason).toBe(false);
    expect(s.window?.first).toEqual(d(2027, 1, 1));
  });

  it("ignores the time of day", () => {
    expect(season(christmas, new Date(2026, 11, 30, 23, 59)).inSeason).toBe(true);
    expect(startOfDay(new Date(2026, 11, 30, 23, 59))).toEqual(d(2026, 12, 30));
  });
});

describe("formatting", () => {
  const today = d(2026, 11, 22);
  it("shows month and day, adding the year only for a date beyond next year", () => {
    expect(shortDate(d(2026, 11, 15), today)).toBe("Nov 15");
    expect(shortDate(d(2027, 1, 1), today)).toBe("Jan 1");
    expect(shortDate(d(2028, 2, 27), today)).toBe("Feb 27, 2028");
  });

  it("writes a range with an en dash", () => {
    const w = windowFor(christmas, 2026)!;
    expect(range(w, today)).toBe("Nov 15 – Dec 30");
  });

  it("writes a long date with weekday and optionally the year", () => {
    expect(longDate(d(2026, 12, 25))).toBe("Fri, Dec 25");
    expect(longDate(d(2026, 12, 25), true)).toBe("Fri, Dec 25, 2026");
  });

  it("says the window in days", () => {
    expect(describeWindow(40, 5)).toBe("40 days before + 5 days after");
    expect(describeWindow(1, 0)).toBe("1 day before + 0 days after");
  });
});
