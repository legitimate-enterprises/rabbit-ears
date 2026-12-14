// What a library grid decides from watch state and the picks, kept apart from drawing it.
import type { Schemas } from "@rabbit-ears/core";
import { inProgress, title } from "@rabbit-ears/core/data";
import type { State } from "./components/controls";

type Item = Schemas["Item"];
type WatchState = Schemas["WatchState"];
type ShowProgress = Schemas["ShowProgress"];

/** What one title adds to the filters and sorts, worked out once so they never rescan a show's episodes. */
export interface Stat {
  unwatched: number;
  started: boolean;
  seasons: number;
  /** When it was last played, in ms; 0 for never. */
  played: number;
}

/** A show's counts come from its progress, a movie's from its own watch state. */
export function statsOf(
  tv: boolean,
  list: Item[],
  progress: Map<string, ShowProgress> | undefined,
  states: Map<string, WatchState> | undefined,
) {
  return new Map(
    list.map((i) => {
      const p = progress?.get(i.id);
      const w = states?.get(i.id);
      const at = tv ? p?.lastPlayedAt : w?.lastPlayedAt;
      const stat: Stat = {
        unwatched: tv ? (p?.unwatched ?? 0) : w?.watched ? 0 : 1,
        started: tv ? !!p?.inProgress : inProgress(w),
        seasons: tv ? (p?.seasons ?? 0) : 0,
        played: Date.parse(at ?? "") || 0,
      };
      return [i.id, stat] as const;
    }),
  );
}

/** Whether a title belongs to the audience pick, as the server shows it. */
const forAudience = (i: Item, pick: string | undefined) => !pick || i.shownAudience === pick;

/** base filtered by the picks and ordered by the sort. */
export function arrange(
  base: Item[],
  stats: Map<string, Stat>,
  s: State,
  starred: ReadonlySet<string> | undefined,
  inGenre: ReadonlySet<string> | undefined,
) {
  const keeps = [
    (i: Item) => !s.on.has("unwatched") || stats.get(i.id)!.unwatched > 0,
    (i: Item) => !s.on.has("inProgress") || stats.get(i.id)!.started,
    (i: Item) => !s.on.has("favorites") || !!starred?.has(i.id),
    (i: Item) => forAudience(i, s.pick2),
    (i: Item) => !s.pick || !!inGenre?.has(i.id),
  ];
  const played = (i: Item) => stats.get(i.id)!.played;
  return base
    .filter((i) => keeps.every((k) => k(i)))
    .sort((a, b) => {
      if (s.sort === "Title")
        return (a.sortTitle ?? title(a)).localeCompare(b.sortTitle ?? title(b));
      if (s.sort === "Released") return (b.parsedYear ?? 0) - (a.parsedYear ?? 0);
      if (s.sort === "Last watched") return played(b) - played(a);
      return b.addedAt.localeCompare(a.addedAt);
    });
}
