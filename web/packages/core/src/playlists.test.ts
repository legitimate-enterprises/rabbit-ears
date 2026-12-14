import { describe, expect, it } from "vitest";
import type { Schemas } from "./api";
import {
  anyStarted,
  count,
  currentRow,
  describe as describeEntry,
  editable,
  entryStatus,
  listPath,
  rowTitle,
  sharedBy,
  statusBadges,
  type PlayRow,
  type PlaylistEntry,
} from "./playlists";

const item = (id: string, kind: string, extra = {}) =>
  ({ id, libraryId: "l", kind, parsedTitle: id, addedAt: "", ...extra }) as Schemas["Item"];
const entry = (extra: Partial<PlaylistEntry>): PlaylistEntry =>
  ({
    id: "e",
    playlistId: "p",
    position: 0,
    itemCount: 1,
    durationMs: 0,
    addedAt: "",
    kind: "movie",
    ...extra,
  }) as PlaylistEntry;

describe("words", () => {
  it("counts in the kind's noun and links to the kind's playlists", () => {
    expect(count({ kind: "movies", itemCount: 1 })).toBe("1 movie");
    expect(count({ kind: "tv", itemCount: 13 })).toBe("13 episodes");
    expect(count({ kind: "music", itemCount: 0 })).toBe("0 songs");
    expect(count({ kind: "youtube", itemCount: 2 })).toBe("2 videos");
    expect(listPath("music")).toBe("/music?view=playlists");
    expect(sharedBy({ ownerName: "Helga" })).toBe("Shared by Helga");
    expect(sharedBy({})).toBe("");
  });

  it("lists the Shared badge before the Smart one", () => {
    expect(statusBadges({ smart: true, shared: true })).toEqual(["Shared", "Smart"]);
    expect(statusBadges({ smart: true })).toEqual(["Smart"]);
    expect(statusBadges({})).toEqual([]);
  });
});

describe("editable", () => {
  it("is for an adult with write or owner access to a plain list only", () => {
    const adult = { kind: "adult" };
    expect(editable(adult, { access: "owner", smart: false })).toBe(true);
    expect(editable(adult, { access: "write" })).toBe(true);
    expect(editable(adult, { access: "read" })).toBe(false);
    expect(editable(adult, { access: "owner", smart: true })).toBe(false);
    expect(editable({ kind: "kid" }, { access: "owner" })).toBe(false);
  });
});

describe("describe", () => {
  it("names a movie with its edition, a season by its show, a show alone", () => {
    expect(
      describeEntry(
        entry({
          itemId: "m",
          item: item("m", "movie", { parsedTitle: "Heat" }),
          editionName: "Extended",
        }),
      ),
    ).toMatchObject({
      title: "Heat · Extended",
      href: "/movie/m",
      art: { id: "m", kind: "movie" },
    });
    const season = describeEntry(
      entry({
        kind: "season",
        itemId: "s",
        itemCount: 12,
        item: item("s", "season", { seasonNumber: 1 }),
        show: item("sh", "show", { parsedTitle: "Slow Burn" }),
      }),
    );
    expect(season).toMatchObject({ title: "Slow Burn · Season 1", href: "/season/s" });
    expect(season.sub).toContain("12 episodes");
    expect(
      describeEntry(entry({ kind: "season", itemId: "s", item: item("s", "season") })).title,
    ).toBe(" · Specials");
    expect(
      describeEntry(
        entry({ kind: "show", itemId: "x", item: item("x", "show", { parsedTitle: "Heat" }) }),
      ),
    ).toMatchObject({ title: "Heat", href: "/show/x" });
  });

  it("names an episode with its show, and a collection by its movies", () => {
    expect(
      describeEntry(
        entry({
          kind: "episode",
          itemId: "e1",
          item: item("e1", "episode", { parsedTitle: "Pilot" }),
          show: item("sh", "show", { parsedTitle: "Heat" }),
        }),
      ),
    ).toMatchObject({ title: "Pilot", sub: "Heat", href: "/episode/e1", art: { kind: "show" } });
    expect(
      describeEntry(
        entry({
          kind: "collection",
          itemCount: 3,
          collection: { id: "c", name: "MCU", posterUrl: "/p.jpg" } as Schemas["Collection"],
        }),
      ),
    ).toEqual({
      title: "MCU",
      sub: "3 movies",
      href: "/collection/c",
      art: { id: "c", url: "/p.jpg", kind: "collection" },
    });
  });

  it("makes a song a row that plays, its art the album's", () => {
    expect(
      describeEntry(
        entry({
          kind: "song",
          itemId: "s1",
          song: {
            id: "s1",
            title: "Nude",
            artistName: "Radiohead",
            albumTitle: "In Rainbows",
            albumId: "al",
            posterUrl: "/a.jpg",
          } as Schemas["MusicSong"],
        }),
      ),
    ).toEqual({
      title: "Nude",
      sub: "Radiohead · In Rainbows",
      href: "",
      art: { id: "al", url: "/a.jpg", kind: "album" },
    });
  });

  it("opens videos, channels, artists and albums on their pages", () => {
    const hrefs = [
      entry({
        kind: "video",
        itemId: "v",
        video: { id: "v", title: "V", durationMs: 1000 } as never,
      }),
      entry({ kind: "channel", itemId: "c", channel: { id: "c", title: "C" } as never }),
      entry({ kind: "artist", itemId: "a", artist: { id: "a", name: "A" } as never }),
      entry({
        kind: "album",
        itemId: "b",
        album: { id: "b", title: "B", artistName: "A" } as never,
      }),
    ].map((e) => describeEntry(e).href);
    expect(hrefs).toEqual(["/video/v", "/channel/c", "/artist/a", "/album/b"]);
  });
});

describe("watch state of a playlist's rows", () => {
  const row = (entryId: string, itemId: string, extra = {}): PlayRow =>
    ({ entryId, itemId, kind: "episode", ...extra }) as PlayRow;
  const ws = new Map([
    ["a", { watched: true }],
    ["b", { positionMs: 5 }],
  ]);

  it("adds an entry's rows up, a video carrying its own state", () => {
    expect(entryStatus([], ws)).toBeUndefined();
    expect(entryStatus([row("e", "a")], ws)).toBe("watched");
    expect(entryStatus([row("e", "a"), row("e", "c")], ws)).toBe("partial");
    expect(entryStatus([row("e", "b")], ws)).toBe("partial");
    expect(entryStatus([row("e", "c")], ws)).toBe("unwatched");
    expect(entryStatus([row("e", "a", { video: { watched: false } })], ws)).toBe("unwatched");
    expect(anyStarted([row("e", "a"), row("e", "b")], ws)).toBe(true);
    expect(anyStarted([row("e", "a")], ws)).toBe(false);
  });

  it("finds the row progress is at, though the list shifted since", () => {
    const order = [row("e1", "x"), row("e2", "y"), row("e3", "z")];
    const at = (index: number, itemId: string, entryId = "e2") =>
      ({ index, itemId, entryId }) as never;
    expect(currentRow(order, at(1, "y"))).toBe(1);
    expect(currentRow(order, at(0, "z", "e3"))).toBe(2);
    expect(currentRow(order, at(0, "y", "gone"))).toBe(1);
    expect(currentRow(order, at(0, "nope"))).toBe(-1);
  });

  it("titles a row by its video, item or song", () => {
    expect(rowTitle(row("e", "a", { video: { title: "V" } }))).toBe("V");
    expect(rowTitle(row("e", "a", { song: { title: "S" } }))).toBe("S");
    expect(rowTitle(row("e", "a", { item: { parsedTitle: "I" } }))).toBe("I");
    expect(rowTitle(row("e", "a"))).toBe("");
  });
});
