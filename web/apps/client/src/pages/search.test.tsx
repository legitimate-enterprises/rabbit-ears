// Search: every kind a query finds, in the order the sections run.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, item, page, renderApp, shell, ts } from "../test-support";

const found = (extra = {}) => ({
  movies: [],
  shows: [],
  episodes: [],
  people: [],
  artists: [],
  albums: [],
  songs: [],
  channels: [],
  videos: [],
  ...extra,
});
const open = (path: string, result: object, extra = {}) =>
  renderApp(
    path,
    shell({
      "GET /search": result,
      [`GET /profiles/${uid(1)}/watch-state`]: page([
        { itemId: uid(10), watched: true, positionMs: 0 },
      ]),
      [`GET /profiles/${uid(1)}/show-progress`]: page([
        { showId: uid(20), seasons: 2, episodes: 4, unwatched: 4, inProgress: false },
      ]),
      ...extra,
    }),
  );

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("search", () => {
  it("asks for a title or a name before there is a query", async () => {
    open("/search", found());
    expect(await screen.findByRole("heading", { name: "Search" })).toBeTruthy();
    expect(screen.getByText("Type a title or a name.")).toBeTruthy();
    expect(calls.some((c) => c.key === "GET /search")).toBe(false);
  });

  it("searches for the trimmed query and says when nothing matches it", async () => {
    open("/search?q=%20zzz%20", found());
    expect(await screen.findByText("Nothing matches "zzz".")).toBeTruthy();
    expect(calls.find((c) => c.key === "GET /search")!.query).toBe("?q=zzz");
    expect(screen.getByText(""zzz"")).toBeTruthy();
  });

  it("lists movies, then TV with episodes before shows, marked by what is watched", async () => {
    open(
      "/search?q=t",
      found({
        movies: [item(10, "movie", { parsedTitle: "Toy Story" }), item(11, "movie")],
        episodes: [item(30, "episode", { parsedTitle: "Pilot", showTitle: "Severance" })],
        shows: [item(20, "show", { parsedTitle: "Severance" })],
      }),
    );
    const movies = await screen.findByRole("region", { name: "Movies" });
    expect(
      within(movies)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href")),
    ).toEqual([`/movie/${uid(10)}`, `/movie/${uid(11)}`]);
    // The watched one carries no dot, the other an unwatched one.
    const [watched, unwatched] = within(movies).getAllByRole("link");
    expect(within(watched).queryByRole("img", { name: "Unwatched", hidden: true })).toBeNull();
    expect(within(unwatched).getByRole("img", { name: "Unwatched", hidden: true })).toBeTruthy();
    const tv = screen.getByRole("region", { name: "TV" });
    expect(
      within(tv)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href")),
    ).toEqual([`/episode/${uid(30)}`, `/show/${uid(20)}`]);
    // An episode's caption names its show.
    expect(tv.querySelector(`a[href="/episode/${uid(30)}"]`)!.textContent).toContain("Severance");
    // A show is marked by its progress.
    expect(
      within(tv.querySelector<HTMLElement>(`a[href="/show/${uid(20)}"]`)!).getByRole("img", {
        name: "Unwatched",
        hidden: true,
      }),
    ).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Movies",
      "TV",
    ]);
  });

  it("lists music, YouTube and people after them", async () => {
    open(
      "/search?q=a",
      found({
        songs: [
          {
            id: uid(40),
            libraryId: uid(3),
            albumId: uid(41),
            albumTitle: "Album A",
            albumArtistId: uid(42),
            artistId: uid(42),
            artistName: "Artist A",
            title: "Song A",
            durationMs: 185_000,
            lossless: false,
          },
        ],
        albums: [
          {
            id: uid(41),
            libraryId: uid(3),
            artistId: uid(42),
            artistName: "Artist A",
            title: "Album A",
            songCount: 1,
            durationMs: 1,
            lossless: false,
            genres: [],
            addedAt: ts,
          },
        ],
        artists: [
          {
            id: uid(42),
            libraryId: uid(3),
            name: "Artist A",
            sortName: "A",
            albumCount: 1,
            songCount: 1,
            genres: [],
            addedAt: ts,
          },
        ],
        videos: [
          {
            id: uid(50),
            libraryId: uid(4),
            channelId: uid(51),
            channelTitle: "Chan",
            title: "Video A",
            watched: false,
            positionMs: 0,
            addedAt: ts,
          },
        ],
        channels: [
          {
            id: uid(51),
            libraryId: uid(4),
            title: "Chan",
            videoCount: 2,
            unwatchedCount: 2,
            shownAudience: "adults",
            addedAt: ts,
          },
        ],
        people: [{ id: uid(60), name: "Person A" }],
      }),
      { "GET /youtube/videos": page([]) },
    );
    const music = await screen.findByRole("region", { name: "Music" });
    const song = within(music).getByRole("button", { name: /Song A/ });
    expect(song.textContent).toContain("Artist A · Album A");
    expect(song.textContent).toContain("3:05");
    expect(
      within(music)
        .getByRole("link", { name: /Album A/ })
        .getAttribute("href"),
    ).toBe(`/album/${uid(41)}`);
    expect(music.querySelector(`a[href="/artist/${uid(42)}"]`)!.textContent).toContain("1 album");
    const youtube = screen.getByRole("region", { name: "YouTube" });
    expect(
      within(youtube)
        .getByRole("link", { name: /Video A/ })
        .getAttribute("href"),
    ).toBe(`/video/${uid(50)}`);
    const channel = await within(youtube).findByRole("link", { name: /^Chan/ });
    expect(channel.textContent).toContain("2 videos");
    const people = screen.getByRole("region", { name: "People" });
    expect(within(people).getByRole("link", { name: "Person A" }).getAttribute("href")).toBe(
      `/person/${uid(60)}`,
    );
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Music",
      "YouTube",
      "People",
    ]);
  });

  it("marks a channel with a video in progress as partly watched", async () => {
    open(
      "/search?q=c",
      found({
        channels: [
          {
            id: uid(51),
            libraryId: uid(4),
            title: "Chan",
            videoCount: 2,
            unwatchedCount: 2,
            shownAudience: "adults",
            addedAt: ts,
          },
        ],
      }),
      {
        "GET /youtube/videos": page([
          {
            id: uid(50),
            channelId: uid(51),
            title: "V",
            channelTitle: "Chan",
            watched: false,
            positionMs: 5,
            libraryId: uid(4),
            addedAt: ts,
          },
        ]),
      },
    );
    const channel = await screen.findByRole("link", { name: /^Chan/ });
    expect(within(channel).getByRole("img", { name: "Partly watched", hidden: true })).toBeTruthy();
    expect(calls.find((c) => c.key === "GET /youtube/videos")!.query).toContain("inProgress=true");
  });

  it("finds a title as it is typed in the top bar, and keeps the cursor in the field", async () => {
    const user = userEvent.setup();
    open("/", found({ movies: [item(10, "movie", { parsedTitle: "Toy Story" })] }), {
      [`GET /profiles/${uid(1)}/home`]: { rows: [] },
    });
    const box = await screen.findByRole("searchbox", { name: "Search" });
    await user.type(box, "toy");
    const hit = await screen.findByRole("link", { name: /Toy Story/ }, { timeout: 2000 });
    expect(
      within(screen.getByRole("region", { name: "Movies" })).getByRole("link", {
        name: /Toy Story/,
      }),
    ).toBe(hit);
    expect(location.pathname + location.search).toBe("/search?q=toy");
  });
});
