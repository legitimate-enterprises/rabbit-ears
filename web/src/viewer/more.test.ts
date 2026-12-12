// What each page's More menu holds, by kind of page, profile and progress.
import { describe, expect, it } from "vitest";
import { layout, type MoreFlags, type MoreKind } from "./more";

const adult: MoreFlags = { adult: true, started: false };
const kid: MoreFlags = { adult: false, started: false };

describe("layout", () => {
  it.each<[MoreKind, MoreFlags, string[][]]>([
    ["movie", adult, [["edition", "together"], ["addPlaylist", "addStation"], ["for"]]],
    [
      "movie",
      { ...adult, started: true },
      [["startOver", "edition", "dismiss", "together"], ["addPlaylist", "addStation"], ["for"]],
    ],
    [
      "movie",
      kid,
      [
        ["edition", "together"],
        ["addPlaylist", "addStation"],
      ],
    ],
    [
      "episode",
      { ...adult, started: true },
      [
        ["startOver", "dismiss", "together"],
        ["goShow", "goSeason", "addPlaylist", "addStation"],
        ["for"],
      ],
    ],
    [
      "episode",
      adult,
      [["together"], ["goShow", "goSeason", "addPlaylist", "addStation"], ["for"]],
    ],
    [
      "video",
      { ...adult, started: true },
      [["startOver", "dismiss", "together"], ["goChannel", "addPlaylist", "addStation"], ["for"]],
    ],
    ["show", adult, [["together"], ["addPlaylist", "addStation"], ["for"]]],
    ["season", adult, [["together"], ["goShow", "addPlaylist", "addStation"], ["for"]]],
    ["channel", adult, [["together"], ["addPlaylist", "addStation"], ["for"]]],
    ["channel", kid, [["together"], ["addPlaylist", "addStation"]]],
    ["album", adult, [["goArtist", "addPlaylist", "addStation"]]],
    ["artist", adult, [["addPlaylist", "addStation"]]],
    ["song", adult, [["goArtist", "goAlbum", "addPlaylist", "addStation"]]],
    ["collection", adult, [["together"], ["addPlaylist", "addStation"]]],
    [
      "collection",
      { ...adult, started: true },
      [["startOver", "skip", "clear"], ["together"], ["addPlaylist", "addStation"]],
    ],
    [
      "playlist",
      { ...adult, started: true },
      [["startOver", "skip", "clear"], ["together"], ["addPlaylist", "addStation"], ["owner"]],
    ],
    ["playlist", adult, [["together"], ["addPlaylist", "addStation"], ["owner"]]],
  ])("%s, %j", (kind, flags, sections) => {
    expect(layout(kind, flags)).toEqual(sections);
  });

  it("puts Start over and Dismiss only on an item in progress", () => {
    for (const kind of ["show", "season", "album", "artist", "channel"] as const)
      expect(layout(kind, { ...adult, started: true }).flat()).not.toContain("dismiss");
    expect(layout("movie", adult).flat()).not.toContain("startOver");
  });

  it("gives For to an adult, and only for what an audience can be set on", () => {
    const forKinds = (flags: MoreFlags) =>
      (
        [
          "movie",
          "episode",
          "video",
          "song",
          "show",
          "season",
          "artist",
          "album",
          "collection",
          "playlist",
          "channel",
        ] as const
      ).filter((k) => layout(k, flags).flat().includes("for"));
    expect(forKinds(adult)).toEqual(["movie", "episode", "video", "show", "season", "channel"]);
    expect(forKinds(kid)).toEqual([]);
  });

  it("leaves out the Go to row of the page the menu is on", () => {
    expect(layout("song", { ...adult, page: "album" }).flat()).toEqual([
      "goArtist",
      "addPlaylist",
      "addStation",
    ]);
    expect(layout("song", { ...adult, page: "artist" }).flat()).toEqual([
      "goAlbum",
      "addPlaylist",
      "addStation",
    ]);
  });

  it("gives Watch together to no music", () => {
    for (const kind of ["song", "album", "artist"] as const)
      expect(layout(kind, adult).flat()).not.toContain("together");
  });
});
