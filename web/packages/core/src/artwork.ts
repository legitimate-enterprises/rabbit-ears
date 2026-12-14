// Which image a tile shows, and which placeholder stands in until it loads or when there is none.

export type PlaceholderKind =
  | "movie"
  | "show"
  | "album"
  | "artist"
  | "song"
  | "channel"
  | "video"
  | "playlist"
  | "station"
  | "collection"
  | "person";

const OF_ITEM: Record<string, PlaceholderKind> = {
  movie: "movie",
  show: "show",
  season: "show",
  episode: "show",
  album: "album",
  artist: "artist",
  song: "song",
  channel: "channel",
  video: "video",
};

/** The placeholder an item of this kind shows: a season and an episode show their show's. */
export const placeholderKind = (itemKind: string): PlaceholderKind => OF_ITEM[itemKind] ?? "movie";

/** The image URL the data carries, or none. */
export const artOf = (url: string | undefined) => url || undefined;

/** The image for item i: wide tiles show a movie's or show's backdrop, an episode's still. */
export const artKey = (
  i: { kind: string; posterUrl?: string; backdropUrl?: string },
  wide = false,
): string | undefined => artOf(wide && i.kind !== "episode" ? i.backdropUrl : i.posterUrl);
