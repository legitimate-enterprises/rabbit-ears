// What a page's More menu holds, by kind of page, as sections of named rows. A page supplies the
// rows each name stands for; a name it does not build, or builds empty, leaves its place.
import { moreMenu, setOff } from "./ui";

export type MoreKind =
  | "movie"
  | "episode"
  | "video"
  | "song"
  | "show"
  | "season"
  | "artist"
  | "album"
  | "collection"
  | "playlist"
  | "channel";

export type MoreRow =
  | "startOver"
  | "edition"
  | "skip"
  | "clear"
  | "dismiss"
  | "together"
  | "goShow"
  | "goSeason"
  | "goArtist"
  | "goAlbum"
  | "goChannel"
  | "addPlaylist"
  | "addStation"
  | "owner"
  | "for";

export interface MoreFlags {
  adult: boolean;
  /** An item has a resume position, or a playlist or collection has progress. */
  started: boolean;
  /** The kind of the page the menu is on: the Go to row for that page's own kind is left out. */
  page?: MoreKind;
}

const GO: Partial<Record<MoreKind, MoreRow[]>> = {
  episode: ["goShow", "goSeason"],
  season: ["goShow"],
  song: ["goArtist", "goAlbum"],
  album: ["goArtist"],
  video: ["goChannel"],
};
const AT: Partial<Record<MoreRow, MoreKind>> = {
  goShow: "show",
  goSeason: "season",
  goArtist: "artist",
  goAlbum: "album",
  goChannel: "channel",
};
const TOGETHER: MoreKind[] = [
  "movie",
  "episode",
  "video",
  "show",
  "season",
  "channel",
  "collection",
  "playlist",
];
const FOR: MoreKind[] = ["movie", "show", "season", "episode", "video", "channel"];
const ITEM: MoreKind[] = ["movie", "episode", "video"];

/**
 * The sections of a More menu, in order: a playlist's or collection's progress rows while it has
 * progress; Start over and Dismiss while an item is in progress, with a movie's Edition between
 * them, then Watch together; Go to, then
 * Add to playlist and Add to station; a playlist owner's actions; For, for an adult. Sections
 * with no row are left out.
 */
export function layout(kind: MoreKind, f: MoreFlags): MoreRow[][] {
  const container = kind === "playlist" || kind === "collection";
  const sections: MoreRow[][] = [
    container && f.started ? ["startOver", "skip", "clear"] : [],
    [
      ...(ITEM.includes(kind) && f.started ? (["startOver"] as const) : []),
      ...(kind === "movie" ? (["edition"] as const) : []),
      ...(ITEM.includes(kind) && f.started ? (["dismiss"] as const) : []),
      ...(TOGETHER.includes(kind) ? (["together"] as const) : []),
    ],
    [...(GO[kind] ?? []).filter((r) => AT[r] !== f.page), "addPlaylist", "addStation"],
    kind === "playlist" ? ["owner"] : [],
    f.adult && FOR.includes(kind) ? ["for"] : [],
  ];
  return sections.filter((s) => s.length);
}

type Built = HTMLElement | null | false | undefined | (HTMLElement | null | false | undefined)[];

/**
 * The More button for a page of kind, its menu the sections of layout with the rows build makes
 * for each name, a rule between sections that hold a row. between holds rows that follow the
 * Watch together section's place, as the kids' allow lists do. Null when no row remains.
 */
export function more(
  kind: MoreKind,
  f: MoreFlags,
  build: Partial<Record<MoreRow, () => Built>>,
  between: (HTMLElement | null | false)[] = [],
) {
  const names = layout(kind, f);
  const sections = names.map((s) =>
    s.flatMap((n) => [build[n]?.() ?? []].flat()).filter((e): e is HTMLElement => !!e),
  );
  // The allow lists sit after the lead section, before what adds the title elsewhere.
  const at = names.findIndex((s) => s.includes("addPlaylist"));
  sections.splice(
    Math.max(at, 0),
    0,
    between.filter((e): e is HTMLElement => !!e),
  );
  return moreMenu(setOff(sections));
}
