import { describe, expect, it } from "vitest";
import { age, timeLeft } from "./format";

describe("age", () => {
  it("counts whole years by the calendar, so the birthday itself is the new age", () => {
    expect(age("2020-06-02", new Date(2026, 5, 1, 23, 59))).toBe(5);
    expect(age("2020-06-02", new Date(2026, 5, 2, 0, 0))).toBe(6);
    expect(age("2020-02-29", new Date(2026, 1, 28))).toBe(5);
    expect(age("2020-02-29", new Date(2026, 2, 1))).toBe(6);
  });
});

describe("timeLeft", () => {
  it("words an estimate plainly, coarser as it grows", () => {
    expect(timeLeft(0)).toBe("less than a minute left");
    expect(timeLeft(59)).toBe("less than a minute left");
    expect(timeLeft(90)).toBe("about 2 min left");
    expect(timeLeft(59 * 60 + 40)).toBe("about 1 h left");
    expect(timeLeft(2 * 3600 + 8 * 60)).toBe("about 2 h 10 min left");
    expect(timeLeft(23 * 3600 + 58 * 60)).toBe("about 1 d left");
    expect(timeLeft(3 * 86400 + 4.4 * 3600)).toBe("about 3 d 4 h left");
  });

  it("says nothing without an estimate", () => {
    expect(timeLeft(undefined)).toBeNull();
  });
});
