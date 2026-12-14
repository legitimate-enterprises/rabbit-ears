// What changed for users, by day, as the root changelog-*.json files hold it.

/** One day's changes, each a plain sentence; the files list them newest first. */
export type Entry = { date: string; changes: string[] };

const long = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });

/** "December 5, 2026" for "2026-12-05", whatever the device's time zone. */
export const day = (date: string) => long.format(new Date(`${date}T00:00:00Z`));
