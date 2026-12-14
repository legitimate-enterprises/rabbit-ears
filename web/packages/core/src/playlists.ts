// What a playlist page and its tiles say about playlists: words, who may edit, how an entry
// reads as a row, and what a row's watch state adds up to.
import type { Schemas } from "./api";
import { title } from "./data";
import type { PlaceholderKind } from "./artwork";
import { placeholderKind } from "./artwork";
import { named } from "./editions";
import { episodeSubOut, movieSub, plural, seasonSub, showSub, videoSub } from "./format";
import type { PlaylistProgress } from "./progress";
import { watchStatus, type WatchStatus } from "./watched";

export type PlaylistKind = Schemas["PlaylistKind"];
export type Playlist = Schemas["Playlist"];
export type PlaylistEntry = Schemas["PlaylistEntry"];
export type PlayRow = Schemas["PlaylistPlayOrderItem"];

const NOUN: Record<PlaylistKind, string> = {
  movies: "movie",
  tv: "episode",
  music: "song",
  youtube: "video",
};

/** "3 movies": what the playlist counts, in its kind's word. */
export const count = (p: Pick<Playlist, "kind" | "itemCount">) => plural(p.itemCount, NOUN[p.kind]);

/** The page that lists playlists of a kind. */
export const listPath = (kind: PlaylistKind) => `/${kind}?view=playlists`;

export const sharedBy = (p: Pick<Playlist, "ownerName">) =>
  p.ownerName ? `Shared by ${p.ownerName}` : "";

/** Whether the profile adds, removes and reorders the playlist's entries; a smart one's follow its rules. */
export const editable = (profile: { kind: string }, p: Pick<Playlist, "access" | "smart">) =>
  profile.kind === "adult" && p.access !== "read" && !p.smart;

/** The badges a list carries, in order: Shared, then Smart. */
export const statusBadges = (e: { shared?: boolean; smart?: boolean }) => [
  ...(e.shared ? (["Shared"] as const) : []),
  ...(e.smart ? (["Smart"] as const) : []),
];

/** The art of a row and the placeholder that stands in for it. */
export interface RowArt {
  id: string;
  url?: string;
  kind: PlaceholderKind;
}

export interface Described {
  title: string;
  sub: string;
  /** Where the row opens; none for a song, which plays. */
  href: string;
  art: RowArt;
}

/** An entry as a row: what it is called, its subline, where it opens and its art. */
export function describe(e: PlaylistEntry): Described {
  if (e.collection)
    return {
      title: e.collection.name,
      sub: plural(e.itemCount, "movie"),
      href: `/collection/${e.collection.id}`,
      art: { id: e.collection.id, url: e.collection.posterUrl || undefined, kind: "collection" },
    };
  if (e.song)
    return {
      title: e.song.title,
      sub: `${e.song.artistName} · ${e.song.albumTitle}`,
      href: "",
      art: { id: e.song.albumId, url: e.song.posterUrl || undefined, kind: "album" },
    };
  const card = e.item ?? e.album ?? e.artist ?? e.video ?? e.channel;
  const art: RowArt = {
    id: e.itemId!,
    url: card?.posterUrl || undefined,
    kind: placeholderKind(e.kind),
  };
  const contains = (noun: string) => plural(e.itemCount, noun);
  if (e.video)
    return {
      title: e.video.title,
      sub: videoSub(e.video, true),
      href: `/video/${e.video.id}`,
      art,
    };
  if (e.channel)
    return { title: e.channel.title, sub: contains("video"), href: `/channel/${e.itemId}`, art };
  if (e.artist)
    return { title: e.artist.name, sub: contains("song"), href: `/artist/${e.itemId}`, art };
  if (e.album)
    return {
      title: e.album.title,
      sub: `${e.album.artistName} · ${contains("song")}`,
      href: `/album/${e.itemId}`,
      art,
    };
  const i = e.item;
  const show = e.show ? title(e.show) : (e.item?.showTitle ?? "");
  if (e.kind === "show")
    return { title: i ? title(i) : "", sub: i ? showSub(i) : "", href: `/show/${e.itemId}`, art };
  if (e.kind === "season")
    return {
      title: `${show} · ${i?.seasonNumber ? `Season ${i.seasonNumber}` : "Specials"}`,
      sub: i ? seasonSub(i, e.itemCount, e.show?.metadata?.runtimeMinutes) : "",
      href: `/season/${e.itemId}`,
      art,
    };
  return {
    title: named(i ? title(i) : "", e.editionName),
    sub: !i ? "" : i.kind === "episode" ? episodeSubOut(i, show) : movieSub(i),
    href: `/${e.kind}/${e.itemId}`,
    art,
  };
}

/** A row's title as the span beside Play names it. */
export const rowTitle = (r: PlayRow) =>
  r.video?.title ?? (r.item ? title(r.item) : (r.song?.title ?? ""));

type Played = { watched?: boolean; positionMs?: number };
/** The state a play-order row's item has: a video carries its own. */
const stateOf = (r: PlayRow, ws: Map<string, Played>): Played | undefined =>
  r.video ?? ws.get(r.itemId);

/** What the rows of one entry add up to; undefined for an entry that has no row. */
export function entryStatus(rows: PlayRow[], ws: Map<string, Played>): WatchStatus | undefined {
  if (!rows.length) return undefined;
  const states = rows.map((r) => stateOf(r, ws));
  return watchStatus({
    total: rows.length,
    watched: states.filter((x) => x?.watched).length,
    started: states.some((x) => (x?.positionMs ?? 0) > 0),
  });
}

/** Whether any row of the play order has a resume position. */
export const anyStarted = (order: PlayRow[], ws: Map<string, Played>) =>
  order.some((r) => (stateOf(r, ws)?.positionMs ?? 0) > 0);

/** The index of the play-order row progress is at, which the list may have shifted since. */
export function currentRow(order: PlayRow[], p: PlaylistProgress) {
  if (order[p.index]?.itemId === p.itemId) return p.index;
  const same = order.findIndex((r) => r.entryId === p.entryId && r.itemId === p.itemId);
  return same >= 0 ? same : order.findIndex((r) => r.itemId === p.itemId);
}
