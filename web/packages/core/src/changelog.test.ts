// The hand-written root changelog-*.json files, which the apps bundle, and their dates.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { day } from "./changelog";

const read = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../../${name}`, import.meta.url), "utf8"));
const serverChangelog = read("changelog-server.json");
const webChangelog = read("changelog-web.json");

/** Why log breaks the shape the pages read, or "" when it holds. */
function problem(log: unknown): string {
  if (!Array.isArray(log)) return "not an array";
  let newer = "";
  for (const [i, e] of log.entries()) {
    const at = `entry ${i}`;
    if (typeof e !== "object" || e === null) return `${at} is not an object`;
    const keys = Object.keys(e).sort().join(",");
    if (keys !== "changes,date") return `${at} has keys ${keys}, not date and changes`;
    const { date, changes } = e as { date: unknown; changes: unknown };
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date))
      return `${at} date is not YYYY-MM-DD`;
    if (new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)
      return `${at} date ${date} is not a calendar day`;
    if (newer && date >= newer) return `${at} date ${date} is not older than ${newer}`;
    newer = date;
    if (!Array.isArray(changes) || !changes.length) return `${at} has no changes`;
    if (changes.some((c) => typeof c !== "string" || !c.trim()))
      return `${at} has a change that is not a sentence`;
  }
  return "";
}

describe("changelog files", () => {
  it("changelog-server.json holds dated entries, newest first", () => {
    expect(problem(serverChangelog)).toBe("");
  });

  it("changelog-web.json holds dated entries, newest first", () => {
    expect(problem(webChangelog)).toBe("");
  });

  it("refuses the mistakes a hand edit makes", () => {
    const ok = { date: "2026-12-05", changes: ["Faster scans."] };
    expect(problem([ok])).toBe("");
    expect(problem({})).not.toBe("");
    expect(problem([{ ...ok, version: "1.0.0" }])).not.toBe("");
    expect(problem([{ ...ok, date: "12/05/2026" }])).not.toBe("");
    expect(problem([{ ...ok, date: "2026-02-30" }])).not.toBe("");
    expect(problem([{ ...ok, changes: [] }])).not.toBe("");
    expect(problem([{ ...ok, changes: "Faster scans." }])).not.toBe("");
    expect(problem([{ ...ok, changes: [""] }])).not.toBe("");
    expect(problem([{ ...ok, date: "2026-12-04" }, ok])).not.toBe("");
    expect(problem([ok, ok])).not.toBe("");
  });
});

describe("day", () => {
  const zone = process.env.TZ;
  afterEach(() => {
    process.env.TZ = zone;
  });

  it.each(["America/Los_Angeles", "UTC", "Pacific/Kiritimati"])(
    "reads 2026-12-05 as December 5 in %s",
    (tz) => {
      process.env.TZ = tz;
      expect(day("2026-12-05")).toBe("December 5, 2026");
      expect(day("2027-01-01")).toBe("January 1, 2027");
    },
  );
});
