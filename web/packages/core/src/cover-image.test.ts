// The custom image's choices.
import { describe, expect, it } from "vitest";
import type { Schemas } from "./api";
import { artChoices } from "./cover-image";
import { uid } from "./uid";

type Entry = Schemas["PlaylistEntry"];

const entry = (e: Partial<Entry>): Entry =>
  ({
    id: uid(1),
    playlistId: uid(9),
    position: 0,
    addedAt: "",
    itemCount: 1,
    durationMs: 0,
    ...e,
  }) as Entry;

describe("artChoices", () => {
  it("offers each title once, a backdrop only for movies and TV, nothing for a collection", () => {
    const movie = {
      id: uid(4),
      kind: "movie",
      parsedTitle: "Heat",
      posterUrl: "/api/v2/artwork/w500/heat.jpg",
    } as Schemas["Item"];
    const got = artChoices([
      entry({ itemId: uid(4), kind: "movie", item: movie }),
      entry({ id: uid(2), itemId: uid(4), kind: "movie", item: movie }),
      entry({ id: uid(3), collectionId: uid(8), kind: "collection" }),
      entry({
        id: uid(5),
        itemId: uid(6),
        kind: "album",
        album: { title: "Blue", posterUrl: "/api/v2/artwork/music/b.jpg" } as Schemas["MusicAlbum"],
      }),
      entry({
        id: uid(7),
        itemId: uid(9),
        kind: "video",
        video: { title: "Intro", posterUrl: "/api/v2/artwork/v.jpg" } as Schemas["YouTubeVideo"],
      }),
    ]);
    expect(got).toEqual([
      { itemId: uid(4), kind: "poster", label: "Heat, poster", url: movie.posterUrl },
      { itemId: uid(4), kind: "backdrop", label: "Heat, backdrop", url: undefined },
      { itemId: uid(6), kind: "poster", label: "Blue, poster", url: "/api/v2/artwork/music/b.jpg" },
      { itemId: uid(9), kind: "poster", label: "Intro, poster", url: "/api/v2/artwork/v.jpg" },
    ]);
  });
});
