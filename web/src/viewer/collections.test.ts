// Component tests for movie collections: the real pages and generated client
// against a mocked API.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../shared/api";
import { boot } from "../app";
import { at, calls, mockFetch, none, root, until } from "../shared/testSupport";
import { uid } from "../api/uid";

vi.mock("hls.js", () => ({
  default: class {
    static isSupported = () => true;
  },
}));

const text = (els: Iterable<Element>) => [...els].map((e) => e.textContent);
const button = (r: ParentNode, label: string) =>
  [...r.querySelectorAll<HTMLElement>("button, a")].find((b) => b.textContent === label)!;
const ts = "2026-01-01T00:00:00Z";
const acct = (id: number, name: string, kind = "adult") => ({
  id: uid(id),
  kind,
  name,
  isAdmin: false,
  hasPin: false,
  pinLocked: false,
  pending: false,
  filterMode: "ratings",
  createdAt: ts,
  modifiedAt: ts,
});
const me = (active: number) => ({
  device: { id: uid(1) },
  account: acct(1, "Helga"),
  activeProfileId: uid(active),
  household: { id: uid(1), name: "Helga", adultId: uid(1), createdAt: ts },
  profiles: [acct(1, "Helga"), acct(2, "Jason", "kid")],
});
const page = (items: unknown[]) => ({ items });
const base = (active = 1) => ({
  "GET /health": { status: "ok", version: "1.0.0", setupRequired: false },
  "GET /me": me(active),
  [`GET /profiles/${uid(1)}/watch-state`]: page([]),
  [`GET /profiles/${uid(2)}/watch-state`]: page([]),
  [`GET /profiles/${uid(1)}/show-progress`]: page([]),
  [`GET /profiles/${uid(2)}/show-progress`]: page([]),
  "GET /genres": page([]),
  "GET /items": page([]),
});
const col = (
  id: number,
  name: string,
  movieCount = 2,
  unwatchedCount = movieCount,
  inProgress = false,
) => ({
  id: uid(id),
  posterUrl: `/api/v2/artwork/w500/${uid(id)}.jpg`,
  name,
  movieCount,
  unwatchedCount,
  inProgress,
  tmdbId: id,
  overview: "A franchise.",
  createdAt: ts,
  modifiedAt: ts,
});
const movie = (id: number, name: string, year: number, extra = {}) => ({
  id: uid(id),
  libraryId: uid(1),
  kind: "movie",
  parsedTitle: name,
  parsedYear: year,
  addedAt: ts,
  modifiedAt: ts,
  ...extra,
});
const MOVIES = [movie(30, "Dune", 1984), movie(31, "Arrival", 2016)];
const pl = (id: number, name: string) => ({
  id: uid(id),
  profileId: uid(1),
  access: "owner",
  name,
  kind: "movies",
  itemCount: 2,
  durationMs: 0,
  createdAt: ts,
  modifiedAt: ts,
});

beforeEach(() => {
  calls.length = 0;
  setToken("tok");
  document.body.replaceChildren();
});

describe("Collections view", () => {
  const routes = {
    "GET /collections": page([col(7, "Dune saga"), col(8, "Alien", 1)]),
  };

  it("lists collections as tiles for an adult", async () => {
    await at("#/movies?view=collections");
    const r = root();
    await boot(r, { fetch: mockFetch({ ...base(), ...routes }) });
    await until(() => r.querySelector(".grid .poster"));
    expect(text(r.querySelectorAll(".vt a"))).toEqual([
      "Movies",
      "Collections",
      "Playlists",
      "Stations",
    ]);
    expect(r.querySelector(".vt [aria-current=page]")!.getAttribute("href")).toBe(
      "#/movies?view=collections",
    );
    expect(r.querySelector(".chip")).toBeNull();
    expect(text(r.querySelectorAll(".grid .poster b"))).toEqual(["Dune saga", "Alien"]);
    expect(text(r.querySelectorAll(".grid .poster .sub"))).toEqual(["2 movies", "1 movie"]);
    expect(r.querySelector<HTMLAnchorElement>(".grid .poster")!.getAttribute("href")).toBe(
      `#/collection/${uid(7)}`,
    );
    expect(r.querySelector(".grid .art")!.getAttribute("data-art")).toBe(
      `/api/v2/artwork/w500/${uid(7)}.jpg`,
    );
  });

  it("marks a collection full, half or not at all by what is watched", async () => {
    await at("#/movies?view=collections");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        "GET /collections": page([
          col(7, "Fresh"),
          col(8, "Some", 3, 2),
          col(9, "Going", 2, 2, true),
          col(10, "Done", 2, 0),
        ]),
      }),
    });
    await until(() => r.querySelector(".grid .poster"));
    const dot = (name: string) =>
      [...r.querySelectorAll(".grid .poster")]
        .find((p) => p.querySelector("b")!.textContent === name)!
        .querySelector(".dot");
    expect(dot("Fresh")!.classList.contains("half")).toBe(false);
    expect(dot("Some")!.classList.contains("half")).toBe(true);
    expect(dot("Going")!.classList.contains("half")).toBe(true);
    expect(dot("Done")).toBeNull();
  });

  it("lists them for a kid, with no Playlists", async () => {
    await at("#/movies?view=collections");
    const r = root();
    await boot(r, { fetch: mockFetch({ ...base(2), ...routes }) });
    await until(() => r.querySelector(".grid .poster"));
    expect(text(r.querySelectorAll(".vt a"))).toEqual(["Movies", "Collections", "Stations"]);
  });

  it("gives a kid's TV page no Collections or Playlists", async () => {
    await at("#/tv");
    const r = root();
    await boot(r, { fetch: mockFetch(base(2)) });
    await until(() => r.querySelector(".ctl"));
    expect(text(r.querySelectorAll("nav[aria-label=View] a"))).toEqual(["Shows", "Stations"]);
  });
});

describe("collection page", () => {
  const routes = (c: ReturnType<typeof col>) => ({
    ...base(),
    [`GET /collections/${c.id}`]: c,
    [`GET /collections/${c.id}/movies`]: page(MOVIES),
    [`GET /profiles/${uid(1)}/playlists`]: page([pl(5, "Weekend")]),
    [`POST /profiles/${uid(1)}/playlists/${uid(5)}/entries`]: {},
  });

  it("shows its movies, overview and Add to playlist, and nothing to edit", async () => {
    await at(`#/collection/${uid(8)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(routes(col(8, "Dune saga"))) });
    await until(() => r.querySelector(".tracks"));
    expect(r.querySelector("h1")!.textContent).toBe("Dune saga");
    expect(r.querySelector(".synopsis")!.textContent).toBe("A franchise.");
    expect(text(r.querySelectorAll(".tracks .tr b")).map((t) => t!.slice(0, 4))).toEqual([
      "Dune",
      "Arri",
    ]);
    r.querySelector<HTMLElement>(".tracks .tr")!.click();
    expect(location.hash).toBe(`#/movie/${uid(30)}`);
    await at(`#/collection/${uid(8)}`);

    button(r, "Add to playlist").click();
    await until(() => document.querySelector("[role=dialog] .choices button"));
    button(document.querySelector("[role=dialog]")!, "Weekend").click();
    await until(() => button(r, "Added to Weekend"));
    expect(
      calls.find((c) => c.key === `POST /profiles/${uid(1)}/playlists/${uid(5)}/entries`)!.body,
    ).toEqual({
      collectionId: uid(8),
    });
    for (const label of ["Rename", "Delete", "Edit order"])
      expect(button(r, label)).toBeUndefined();
    expect(r.querySelector("[aria-label^=Remove]")).toBeNull();
  });

  it("gives a kid the movies and nothing to change", async () => {
    await at(`#/collection/${uid(8)}`);
    const r = root();
    await boot(r, { fetch: mockFetch({ ...routes(col(8, "Dune saga")), ...base(2) }) });
    await until(() => r.querySelector(".tracks"));
    expect(r.querySelectorAll(".tracks .qrow")).toHaveLength(2);
    for (const label of ["Rename", "Delete", "Add to playlist"])
      expect(button(r, label)).toBeUndefined();
    expect(r.querySelector("[aria-label^=Remove]")).toBeNull();
  });
});

describe("movie details", () => {
  const routes = (collections: unknown[]) => ({
    ...base(),
    [`GET /items/${uid(30)}`]: movie(30, "Dune", 1984, { collections }),
    "GET /media-files": page([]),
    [`GET /items/${uid(30)}/credits`]: { cast: [], crew: [] },
  });

  it("names its collections as links", async () => {
    await at(`#/movie/${uid(30)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch(routes([col(7, "Dune saga"), col(8, "Alien")])),
    });
    await until(() => r.querySelector("dl.kv"));
    const links = [...r.querySelectorAll<HTMLAnchorElement>("dl.kv a")];
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Dune saga", `#/collection/${uid(7)}`],
      ["Alien", `#/collection/${uid(8)}`],
    ]);
  });
});

describe("playlist with a collection", () => {
  it("draws a collection entry as one row and sends its collectionId on reorder", async () => {
    const entry = (id: number, position: number, extra: object) => ({
      id: uid(id),
      playlistId: uid(5),
      position,
      itemCount: 1,
      durationMs: 0,
      addedAt: ts,
      ...extra,
    });
    let entries = [
      entry(1, 0, {
        kind: "collection",
        collectionId: uid(8),
        itemCount: 2,
        collection: col(8, "Dune saga"),
      }),
      entry(2, 1, { kind: "movie", itemId: uid(30), item: MOVIES[0] }),
    ];
    await at(`#/playlist/${uid(5)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        [`GET /profiles/${uid(1)}/playlists/${uid(5)}`]: pl(5, "Weekend"),
        [`GET /profiles/${uid(1)}/playlists/${uid(5)}/entries`]: () => page(entries),
        [`GET /profiles/${uid(1)}/playlists/${uid(5)}/play-order`]: page([]),
        [`PUT /profiles/${uid(1)}/playlists/${uid(5)}/entries/${uid(1)}`]: () => (
          (entries = [entries[1], entries[0]]),
          entries[1]
        ),
        [`DELETE /profiles/${uid(1)}/playlists/${uid(5)}/entries/${uid(2)}`]: () => (
          (entries = entries.filter((e) => e.id !== uid(2))),
          none()
        ),
      }),
    });
    await until(() => r.querySelector(".tracks"));
    const first = r.querySelector(".tracks .qrow")!;
    expect(first.querySelector("b")!.textContent).toBe("Dune saga2 movies");
    expect(first.querySelector(".art")!.getAttribute("data-art")).toBe(
      `/api/v2/artwork/w500/${uid(8)}.jpg`,
    );
    first
      .querySelector(".tr")!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true }),
      );
    await until(() =>
      calls.some((c) => c.key === `PUT /profiles/${uid(1)}/playlists/${uid(5)}/entries/${uid(1)}`),
    );
    expect(
      calls.find((c) => c.key === `PUT /profiles/${uid(1)}/playlists/${uid(5)}/entries/${uid(1)}`)!
        .body,
    ).toEqual({
      collectionId: uid(8),
      position: 1,
    });
    await until(() => r.querySelector(".tracks .qrow b")!.textContent!.startsWith("Dune"));
    r.querySelector<HTMLElement>("[aria-label='Remove Dune']")!.click();
    await until(() => r.querySelectorAll(".tracks .qrow").length === 1);
    r.querySelector<HTMLElement>(".tracks .tr")!.click();
    expect(location.hash).toBe(`#/collection/${uid(8)}`);
  });
});
