import { describe, expect, it } from "vitest";
import { age, agoShort, LOG_LEVELS, platformName, timeLeft } from "./admin-format";
import { modelName, simulated } from "./device-models";

describe("agoShort", () => {
  it("is compact, with no space before the unit", () => {
    const now = Date.parse("2026-01-10T12:00:00Z");
    expect(agoShort(undefined, now)).toBe("Never");
    expect(agoShort("2026-01-10T11:59:30Z", now)).toBe("Just now");
    expect(agoShort("2026-01-10T11:23:00Z", now)).toBe("37m ago");
    expect(agoShort("2026-01-10T02:00:00Z", now)).toBe("10h ago");
    expect(agoShort("2026-01-06T11:00:00Z", now)).toBe("4d ago");
  });
});

describe("device models", () => {
  it("names Apple hardware and leaves any other model as reported", () => {
    expect(modelName("Mac14,6")).toBe("MacBook Pro (16-inch, 2023)");
    expect(modelName("Google Pixel 9")).toBe("Google Pixel 9");
    expect(modelName("constructor")).toBe("constructor");
  });

  it("tells a simulator from hardware", () => {
    expect(simulated("Google sdk_gphone64_arm64")).toBe(true);
    expect(simulated("arm64")).toBe(true);
    expect(simulated("iPhone16,1")).toBe(false);
    expect(simulated("Google Pixel 9")).toBe(false);
  });
});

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

describe("platformName", () => {
  it("names each platform and leaves an unknown one as reported", () => {
    expect(platformName("tvos")).toBe("Apple TV");
    expect(platformName("macos")).toBe("macOS");
    expect(platformName("watchos")).toBe("watchos");
  });
});

describe("LOG_LEVELS", () => {
  it("labels each level and tags the ones that stand out", () => {
    expect(LOG_LEVELS.warn).toEqual({ label: "Warning", tag: "warn" });
    expect(LOG_LEVELS.error).toEqual({ label: "Error", tag: "err" });
    expect(LOG_LEVELS.troubleshooting).toEqual({ label: "Troubleshooting", tag: "report" });
    expect(LOG_LEVELS.info).toEqual({ label: "Info", tag: "" });
  });
});
