// The root changelog-*.json files, which the build bundles: what changed for users, by day.
import server from "../../../changelog-server.json";
import web from "../../../changelog-web.json";

/** One day's changes, each a plain sentence; the files list them newest first. */
export type Entry = { date: string; changes: string[] };

export const serverChangelog: Entry[] = server;
export const webChangelog: Entry[] = web;

const long = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });

/** "December 5, 2026" for "2026-12-05", whatever the browser's time zone. */
export const day = (date: string) => long.format(new Date(`${date}T00:00:00Z`));
