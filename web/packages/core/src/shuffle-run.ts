// The run a Shuffle press draws: one order of titles the player follows to its end in place of
// the server's up next. It lives in this page load only; a play reached any other way than
// through the run ends it.
import { permute } from "./shuffle";

/** One title of a run. */
export interface Pick {
  id: string;
  title: string;
}

let run: Pick[] = [];

// pos=0 starts each from the beginning, where an absent position resumes; no edition plays the default.
const href = (n: number) => `/play/${run[n].id}?pos=0&shuffle=${n}`;

/** Draws a run of picks and answers the path that plays its first; undefined for none. */
export function startRun(picks: Pick[], random = Math.random): string | undefined {
  if (!picks.length) return undefined;
  run = permute(picks, random);
  return href(0);
}

/**
 * What follows the player's item in the run its query names: undefined after the run's last
 * item or once the run is gone. A query outside a run ends the run and answers null.
 */
export function runNext(itemId: string, query: URLSearchParams) {
  if (!query.has("shuffle")) {
    run = [];
    return null;
  }
  const n = Number(query.get("shuffle"));
  return run[n]?.id === itemId && run[n + 1]
    ? { href: href(n + 1), title: run[n + 1].title }
    : undefined;
}
