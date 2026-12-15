// The Music page: its views, filters, sorts and what was recently played.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { AGGREGATE_MS, invalidateFor } from "../live";
import { calls, renderApp, until } from "../test-support";
import { music, resetMusic } from "./engine";
import { album, artist, base, json, page, SONGS, stubBrowser, ts } from "./test-fixtures";

vi.mock("hls.js", () => ({ default: class {} }));

beforeEach(() => {
  resetMusic();
  calls.length = 0;
  localStorage.clear();
  stubBrowser();
});

const names = (root: ParentNode = document) =>
  [...root.querySelectorAll(".grid b")].map((b) => b.textContent);
const open = (path: string, extra = {}, active = 1) =>
  renderApp(path, { ...base(active), ...extra });
const choose = async (u: ReturnType<typeof userEvent.setup>, trigger: string, row: string) => {
  await u.click(document.querySelector<HTMLElement>(`.ctl ${trigger}`)!);
  await u.click(
    within(document.querySelector<HTMLElement>(`.ctl ${trigger}`)!.parentElement!).getByRole(
      "menuitemradio",
      { name: row },
    ),
  );
};
const favs = (...f: [number, string][]) => ({
  [`GET /profiles/${uid(1)}/favorites`]: (_: unknown, u: URL) =>
    page(
      f
        .filter(([, k]) => k === u.searchParams.get("kind"))
        .map(([id, kind]) => ({ itemId: uid(id), kind, createdAt: ts })),
    ),
});
const favAsked = () => calls.filter((c) => c.key === `GET /profiles/${uid(1)}/favorites`);

describe("music section", () => {
  it("shows albums by default, newest first, sorted and filtered", async () => {
    open("/music");
    const u = userEvent.setup();
    await screen.findByRole("link", { name: /Blue Train/ });
    expect(
      within(screen.getByRole("navigation", { name: "Library" })).getByRole("link", {
        name: "Music",
      }).ariaCurrent,
    ).toBe("page");
    const tabs = within(screen.getByRole("navigation", { name: "View" })).getAllByRole("link");
    expect(tabs.map((a) => a.textContent)).toEqual([
      "Albums",
      "Artists",
      "Songs",
      "Playlists",
      "Stations",
    ]);
    expect(tabs[0].getAttribute("href")).toBe("/music");
    expect(tabs[0].getAttribute("aria-current")).toBe("page");
    expect(screen.getAllByRole("button", { name: "Favorites" }).map((b) => b.textContent)).toEqual([
      "Favorites",
    ]);
    expect(names()).toEqual(["Blue Train", "In Rainbows"]);
    expect(document.querySelector(".grid .sub")!.textContent).toBe("John Coltrane");

    await u.click(screen.getByRole("button", { name: /^Sort:/ }));
    expect(
      within(screen.getByRole("menu", { name: "Sort" }))
        .getAllByRole("menuitemradio")
        .map((r) => r.textContent),
    ).toEqual(["Recently added", "Title", "Artist", "Year"]);
    await u.click(screen.getByRole("button", { name: /^Sort:/ }));
    await u.click(screen.getByRole("button", { name: "Genre" }));
    expect(
      within(screen.getByRole("menu", { name: "Genre" }))
        .getAllByRole("menuitemradio")
        .map((r) => r.textContent),
    ).toEqual(["Any genre", "Jazz", "Rock"]);
    await u.click(screen.getByRole("menuitemradio", { name: "Rock" }));
    expect(names()).toEqual(["In Rainbows"]);
    expect(location.search).toBe("?genre=Rock");
    await choose(u, ".pk", "Any genre");
    await choose(u, ".sortb", "Title");
    expect(names()).toEqual(["Blue Train", "In Rainbows"]);
    await choose(u, ".sortb", "Year");
    expect(names()).toEqual(["In Rainbows", "Blue Train"]);
    expect(localStorage.getItem(`rabbit-ears.sort.${uid(1)}.albums`)).toBe("Year");
  });

  it("filters albums to the profile's favorite albums, never by a favorite song", async () => {
    open("/music", favs([102, "album"], [100, "song"]));
    const u = userEvent.setup();
    await screen.findByRole("link", { name: /Blue Train/ });
    expect(favAsked()).toHaveLength(0);
    await u.click(screen.getByRole("button", { name: "Favorites" }));
    await waitFor(() => expect(names()).toEqual(["Blue Train"]));
    expect(favAsked().map((c) => c.query)).toEqual(["?kind=album&limit=200&offset=0"]);
    expect(location.search).toBe("?favorites=1");
  });

  it("sorts and filters songs on the server by genre, Favorites on the client", async () => {
    const songs = () =>
      calls.filter((c) => c.key === "GET /music/songs" && c.query.includes("offset"));
    open("/music?view=songs&favorites=1", {
      ...favs([2, "song"], [4, "song"], [100, "album"]),
      // The genres albums carry, which songs are filed under; not the artists'.
      "GET /genres": (_: unknown, u: URL) =>
        page(
          u.searchParams.get("kind") === "album"
            ? [
                { id: uid(2), name: "Jazz" },
                { id: uid(1), name: "Rock" },
              ]
            : [{ id: uid(3), name: "Bebop" }],
        ),
      "GET /music/songs": (_: unknown, u: URL) =>
        u.searchParams.get("limit") === "1"
          ? { items: [SONGS[0]], total: 4 }
          : page(u.searchParams.get("genreId") === uid(1) ? SONGS.slice(2) : SONGS),
    });
    const u = userEvent.setup();
    const rows = () =>
      [...document.querySelectorAll(".tracks .tr b")].map((b) => b.firstChild!.textContent);
    await waitFor(() => expect(rows()).toEqual(["Bodysnatchers", "Reckoner"]));
    expect(new URLSearchParams(songs()[0].query).get("sort")).toBe("title");
    await choose(u, ".sortb", "Popular");
    await until(() => songs().some((c) => c.query.includes("sort=popular")));
    expect(localStorage.getItem(`rabbit-ears.sort.${uid(1)}.songs`)).toBe("popular");
    await u.click(document.querySelector<HTMLElement>(".ctl .pk")!);
    expect(
      within(screen.getByRole("menu", { name: "Genre" }))
        .getAllByRole("menuitemradio")
        .map((r) => r.textContent),
    ).toEqual(["Any genre", "Jazz", "Rock"]);
    await u.click(screen.getByRole("menuitemradio", { name: "Rock" }));
    await waitFor(() => expect(rows()).toEqual(["Reckoner"]));
    expect(new URLSearchParams(songs().at(-1)!.query).get("genreId")).toBe(uid(1));
    expect(calls.filter((c) => c.key === "GET /music/albums")).toEqual([]);
    expect(Object.fromEntries(new URLSearchParams(location.search))).toEqual({
      view: "songs",
      favorites: "1",
      sort: "popular",
      genre: uid(1),
    });
  });

  it("reads songs a page at a time, and reads them back to as many as were shown", async () => {
    const songs = () => calls.filter((c) => c.key === "GET /music/songs");
    const paged = {
      "GET /music/songs": (_: unknown, u: URL) =>
        Number(u.searchParams.get("offset")) === 0
          ? { items: SONGS.slice(0, 2), nextOffset: 2, total: 4 }
          : { items: SONGS.slice(2), total: 4 },
    };
    const rows = () => document.querySelectorAll(".tracks .tr").length;
    // A hidden button has no accessible name to find it by.
    const more = () => document.querySelector<HTMLButtonElement>("button.more")!;
    const view = open("/music?view=songs", paged);
    const u = userEvent.setup();
    await waitFor(() => expect(rows()).toBe(2));
    expect(songs().map((c) => new URLSearchParams(c.query).get("offset"))).toEqual(["0"]);
    expect(more().hidden).toBe(false);
    expect(more().textContent).toBe("Show more");
    await u.click(more());
    await waitFor(() => expect(rows()).toBe(4));
    expect(more().hidden).toBe(true);
    expect(new URLSearchParams(location.search).get("shown")).toBe("4");
    view.unmount();

    calls.length = 0;
    open("/music?view=songs&shown=4", paged);
    await waitFor(() => expect(rows()).toBe(4));
    expect(songs().map((c) => new URLSearchParams(c.query).get("offset"))).toEqual(["0", "2"]);
  });

  it.each([
    ["popular", true],
    ["title", false],
  ])(
    "reads songs sorted by %s again for watching: %s, at most once a minute",
    async (sort, does) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const { client } = open(`/music?view=songs&sort=${sort}`, {
          "GET /music/songs": { items: SONGS.slice(0, 2), total: 2 },
        });
        await waitFor(() => expect(document.querySelectorAll(".tracks .tr")).toHaveLength(2));
        const reads = () => calls.filter((c) => c.key === "GET /music/songs").length;
        const before = reads();
        const change = () =>
          invalidateFor(client, [{ kind: "watch_state", itemId: uid(1) } as never]);
        await act(change);
        await new Promise((r) => setTimeout(r, 50));
        expect(reads()).toBe(before);
        vi.setSystemTime(Date.now() + AGGREGATE_MS);
        await act(change);
        await new Promise((r) => setTimeout(r, 50));
        expect(reads()).toBe(does ? before + 1 : before);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("queues every song of the list from a song played, reading the pages not yet shown", async () => {
    open("/music?view=songs&sort=popular", {
      "GET /music/songs": (_: unknown, u: URL) =>
        ({
          0: { items: SONGS.slice(0, 2), nextOffset: 2, total: 4 },
          2: { items: SONGS.slice(2, 3), nextOffset: 3, total: 4 },
          3: { items: SONGS.slice(3), total: 4 },
        })[Number(u.searchParams.get("offset"))],
    });
    const u = userEvent.setup();
    await waitFor(() => expect(document.querySelectorAll(".tracks .tr")).toHaveLength(2));
    await u.click(document.querySelectorAll<HTMLElement>(".tracks .tr")[1]);
    await until(() => music()?.q.songs.length);
    expect(music()!.q.songs.map((x) => x.title)).toEqual(SONGS.map((x) => x.title));
    expect(music()!.q.current!.title).toBe("Bodysnatchers");
    const read = calls
      .filter((c) => c.key === "GET /music/songs")
      .map((c) => new URLSearchParams(c.query));
    expect(read.map((q) => q.get("offset"))).toEqual(["0", "2", "3"]);
    expect(read.every((q) => q.get("sort") === "popular")).toBe(true);
    // The list shows only what was read for it.
    expect(document.querySelectorAll(".tracks .tr")).toHaveLength(2);
  });

  it("says the library has no songs from the first page, and asks only under a genre", async () => {
    open("/music?view=songs", { "GET /music/songs": { items: [], total: 0 } });
    expect(await screen.findByText(/^Nothing here yet/)).toBeTruthy();
    expect(calls.filter((c) => c.key === "GET /music/songs")).toHaveLength(1);
  });

  it("filters artists by genre on the server and by Favorites", async () => {
    open("/music?view=artists", {
      ...favs([51, "artist"]),
      "GET /music/artists": (_: unknown, u: URL) =>
        page(
          u.searchParams.get("genreId") === uid(1)
            ? [artist(50, "Radiohead")]
            : [artist(51, "Coltrane"), artist(50, "Radiohead")],
        ),
    });
    const u = userEvent.setup();
    await screen.findByRole("link", { name: /Coltrane/ });
    expect(document.querySelector(".sortb")).toBeNull();
    await choose(u, ".pk", "Rock");
    await waitFor(() => expect(names()).toEqual(["Radiohead"]));
    await u.click(screen.getByRole("button", { name: "Favorites" }));
    expect(await screen.findByText("No artists match.")).toBeTruthy();
  });

  it("switches to Artists and Songs with the view tabs", async () => {
    open("/music");
    const u = userEvent.setup();
    await screen.findByRole("link", { name: /Blue Train/ });
    await u.click(screen.getByRole("link", { name: "Artists" }));
    const a = await screen.findByRole("link", { name: /Radiohead/ });
    expect(a.getAttribute("href")).toBe(`/artist/${uid(50)}`);
    expect(document.querySelector(".grid .sub")!.textContent).toBe("9 albums");
    await u.click(screen.getByRole("link", { name: "Songs" }));
    await waitFor(() => expect(document.querySelectorAll(".tracks .tr")).toHaveLength(4));
    expect(document.querySelector(".tracks .sub")!.textContent).toBe("Radiohead · In Rainbows");
  });

  it("shows what the profile recently played above Albums, and no row when there is none", async () => {
    open("/music", {
      [`GET /profiles/${uid(1)}/music/recently-played`]: page([
        {
          kind: "playlist",
          playedAt: ts,
          playlist: {
            ...album(9, ""),
            name: "Road trip",
            kind: "music",
            itemCount: 2,
            access: "owner",
            profileId: uid(1),
            createdAt: ts,
            modifiedAt: ts,
          },
        },
        {
          kind: "album",
          playedAt: ts,
          album: album(102, "Blue Train", { artistName: "John Coltrane" }),
        },
        { kind: "artist", playedAt: ts, artist: artist(50, "Radiohead") },
      ]),
    });
    const row = await screen.findByRole("region", { name: "Recently played" });
    expect(within(row).getByRole("heading", { level: 2 }).textContent).toBe("Recently played");
    expect(
      within(row)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href")),
    ).toEqual([`/playlist/${uid(9)}`, `/album/${uid(102)}`, `/artist/${uid(50)}`]);
    expect(names(row)).toEqual([]);
    expect([...row.querySelectorAll(".poster b")].map((b) => b.textContent)).toEqual([
      "Road trip",
      "Blue Train",
      "Radiohead",
    ]);
    expect(row.compareDocumentPosition(screen.getByRole("region", { name: "Albums" }))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(
      calls.find((c) => c.key === `GET /profiles/${uid(1)}/music/recently-played`)!.query,
    ).toBe("?limit=20");
  });

  it("shows no Recently played row when nothing was played, or the read fails", async () => {
    open("/music");
    await screen.findByRole("link", { name: /Blue Train/ });
    expect(calls.some((c) => c.key === `GET /profiles/${uid(1)}/music/recently-played`)).toBe(true);
    expect(screen.queryByRole("region", { name: "Recently played" })).toBeNull();
  });

  it("still shows the albums when the recently played read fails", async () => {
    open("/music", { [`GET /profiles/${uid(1)}/music/recently-played`]: () => json({}, 500) });
    await screen.findByRole("link", { name: /Blue Train/ });
    expect(screen.queryByRole("region", { name: "Recently played" })).toBeNull();
  });

  it("gives kids Music with its own views, and no Playlists view", async () => {
    open("/music", {}, 2);
    await screen.findByRole("link", { name: /Blue Train/ });
    expect(
      within(screen.getByRole("navigation", { name: "View" }))
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual(["Albums", "Artists", "Songs", "Stations"]);
    expect(screen.queryByRole("button", { name: "Select" })).toBeNull();
  });

  it("gives a kid a Playlists view once a playlist is shared, and lists it", async () => {
    open(
      "/music?view=playlists",
      {
        [`GET /profiles/${uid(2)}/playlists`]: page([
          {
            id: uid(9),
            name: "Road trip",
            kind: "music",
            itemCount: 2,
            ownerName: "Helga",
            shared: true,
            smart: false,
            access: "read",
            createdAt: ts,
            modifiedAt: ts,
          },
        ]),
      },
      2,
    );
    const tile = await screen.findByRole("link", { name: /Road trip/ });
    expect(tile.getAttribute("href")).toBe(`/playlist/${uid(9)}`);
    expect(tile.textContent).toContain("2 songs");
    expect(tile.textContent).toContain("Shared by Helga");
    expect(within(tile).getByRole("img", { name: "Shared" })).toBeTruthy();
  });

  it("falls back to Albums for the Playlists view when a kid has none", async () => {
    open("/music?view=playlists", {}, 2);
    expect(await screen.findByRole("link", { name: /Blue Train/ })).toBeTruthy();
  });

  it("lists music playlists with their smart mark, and music stations with what is on", async () => {
    open("/music?view=playlists", {
      [`GET /profiles/${uid(1)}/playlists`]: page([
        {
          id: uid(9),
          name: "New to the library",
          kind: "music",
          itemCount: 4,
          smart: true,
          access: "owner",
          createdAt: ts,
          modifiedAt: ts,
        },
      ]),
      "GET /stations": page([
        {
          id: uid(30),
          name: "Kitchen Radio",
          kind: "music",
          onAir: { status: "off_schedule", upNext: [] },
        },
      ]),
    });
    const tile = await screen.findByRole("link", { name: /New to the library/ });
    expect(within(tile).getByRole("img", { name: "Smart Playlist" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /New to the library/ }).textContent).toContain(
      "4 songs",
    );
    const u = userEvent.setup();
    await u.click(
      within(screen.getByRole("navigation", { name: "View" })).getByRole("link", {
        name: "Stations",
      }),
    );
    const st = await screen.findByRole("link", { name: /Kitchen Radio/ });
    expect(st.getAttribute("href")).toBe(`/station/${uid(30)}`);
    expect(screen.getByRole("link", { name: "New station" }).getAttribute("href")).toBe(
      "/station-new?kind=music",
    );
  });
});
