// The TV and Movies grids: marks, filters, sorts, views and selection.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { AGGREGATE_MS, invalidateFor } from "../live";
import { acct, calls, item, me, none, page, renderApp, shell, ts } from "../test-support";

const shows = [
  item(10, "show", { metadata: { status: "matched", title: "Severance", runtimeMinutes: 60 } }),
];
const progress = (unwatched: number) =>
  page([{ showId: uid(10), seasons: 1, episodes: 3, unwatched, inProgress: false }]);
const watchedState = (id: number) => ({
  itemId: uid(id),
  positionMs: 0,
  watched: true,
  playCount: 1,
  changedAt: ts,
});

/** What the TV grid reads, as profile active (1 is Helga the adult, 2 Jason the kid). */
const tv = (active = 1, extra = {}) =>
  shell({
    "GET /libraries": page([
      { id: uid(1), name: "Movies", kind: "movies" },
      { id: uid(2), name: "TV", kind: "tv" },
    ]),
    "GET /me": me(active),
    [`GET /profiles/${uid(1)}/watch-state`]: page([watchedState(21)]),
    [`GET /profiles/${uid(2)}/watch-state`]: page([]),
    [`GET /profiles/${uid(1)}/show-progress`]: progress(2),
    [`GET /profiles/${uid(2)}/show-progress`]: progress(3),
    "GET /genres": page([]),
    "GET /items": (_: unknown, u: URL) => page(u.searchParams.get("kind") === "show" ? shows : []),
    ...extra,
  });

const tags = () =>
  within(screen.getByRole("group", { name: "Filter" }))
    .getAllByRole("button")
    .filter((b) => b.classList.contains("tag") && !b.classList.contains("pk"));
const names = () =>
  [...document.querySelectorAll(".grid .poster b")].map((b) => b.textContent).sort();

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("a show grid", () => {
  it("re-reads the show progress at most once a minute, whichever show changed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { client } = renderApp("/tv", tv());
      await screen.findByRole("link", { name: /Severance/ });
      const reads = () => calls.filter((c) => c.key.endsWith("/show-progress")).length;
      const before = reads();
      await act(() => invalidateFor(client, [{ kind: "watch_state", itemId: uid(21) } as never]));
      await new Promise((r) => setTimeout(r, 50));
      expect(reads()).toBe(before);
      vi.setSystemTime(Date.now() + AGGREGATE_MS);
      await act(() => invalidateFor(client, [{ kind: "watch_state", itemId: uid(21) } as never]));
      await waitFor(() => expect(reads()).toBe(before + 1));
    } finally {
      vi.useRealTimers();
    }
  });

  it("marks a partly watched show with a half dot, no count, and leads the caption with runtime", async () => {
    const { container } = renderApp("/tv", tv());
    await screen.findByRole("link", { name: /Severance/ });
    expect(container.querySelector(".badge")).toBeNull();
    expect(
      within(screen.getByRole("link", { name: /Severance/ })).getByRole("img", {
        name: "Partly watched",
        hidden: true,
      }),
    ).toBeTruthy();
    expect(container.querySelector(".grid .sub")!.textContent).toBe("1h · 1 season");
  });

  it("names the page by a hidden heading and offers Shows, Stations and, to an adult, Playlists", async () => {
    renderApp("/tv", tv());
    await screen.findByRole("link", { name: /Severance/ });
    expect(screen.getByRole("heading", { level: 1, name: "TV" }).className).toBe("hidden");
    const views = screen.getByRole("navigation", { name: "View" });
    expect(
      within(views)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual(["Shows", "Playlists", "Stations"]);
    expect(within(views).getByRole("link", { name: "Shows" }).getAttribute("aria-current")).toBe(
      "page",
    );
  });

  it("hides the For pick on a kid profile and keeps it for an adult", async () => {
    renderApp("/tv", tv(1));
    await screen.findByRole("link", { name: /Severance/ });
    expect(tags().map((b) => b.textContent)).toEqual(["Unwatched", "Favorites"]);
    expect(screen.getByRole("button", { name: "For" })).toBeTruthy();
    document.body.replaceChildren();
  });

  it("gives a kid no For pick", async () => {
    renderApp("/tv", tv(2));
    await screen.findByRole("link", { name: /Severance/ });
    expect(tags().map((b) => b.textContent)).toEqual(["Unwatched", "Favorites"]);
    expect(screen.queryByRole("button", { name: /^For/ })).toBeNull();
  });
});

describe("a movie grid", () => {
  const long = item(30, "movie", { metadata: { status: "matched", runtimeMinutes: 166 } });
  const movies = (extra = {}) =>
    tv(1, {
      "GET /items": (_: unknown, u: URL) =>
        page(u.searchParams.get("kind") === "movie" ? [long] : []),
      [`GET /profiles/${uid(1)}/watch-state`]: page([watchedState(30)]),
      ...extra,
    });

  it("filters to unwatched, which leaves the empty message, and Clear brings the list back", async () => {
    const user = userEvent.setup();
    renderApp("/movies", movies());
    await screen.findByRole("link", { name: /T30/ });
    expect(document.querySelector(".grid .sub")!.textContent).toBe("2h 46m");
    await user.click(screen.getByRole("button", { name: "Unwatched" }));
    await waitFor(() =>
      expect(document.querySelector(".grid")!.textContent).toBe("No movies match."),
    );
    expect(location.search).toBe("?unwatched=1");
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await screen.findByRole("link", { name: /T30/ });
    expect(location.search).toBe("");
  });

  it("shows how much of a started movie is watched on its poster", async () => {
    renderApp(
      "/movies",
      movies({
        [`GET /profiles/${uid(1)}/watch-state`]: page([
          {
            itemId: uid(30),
            positionMs: 41.5 * 60_000,
            watched: false,
            playCount: 0,
            changedAt: ts,
          },
        ]),
      }),
    );
    const poster = await screen.findByRole("link", { name: /T30/ });
    expect(within(poster).getByRole("img", { name: "25 percent watched" })).toBeTruthy();
  });

  it("reads the watch states and never the show progress for Movies", async () => {
    renderApp("/movies", movies());
    await screen.findByRole("link", { name: /T30/ });
    expect(calls.some((c) => c.key.endsWith("/show-progress"))).toBe(false);
    expect(calls.filter((c) => c.key === "GET /items" && c.query.includes("kind=show"))).toEqual(
      [],
    );
  });

  it("re-reads when a watch event says a title changed", async () => {
    let watched = true;
    const { client } = renderApp(
      "/movies",
      movies({
        [`GET /profiles/${uid(1)}/watch-state`]: () => page(watched ? [watchedState(30)] : []),
      }),
    );
    const poster = await screen.findByRole("link", { name: /T30/ });
    expect(within(poster).queryByRole("img", { name: "Unwatched", hidden: true })).toBeNull();
    watched = false;
    await act(() => invalidateFor(client, [{ kind: "watch_state" } as never]));
    await waitFor(() =>
      expect(within(poster).getByRole("img", { name: "Unwatched", hidden: true })).toBeTruthy(),
    );
  });

  it("re-reads the watch states for a change to a movie it lists, not to another title", async () => {
    const { client } = renderApp("/movies", movies());
    await screen.findByRole("link", { name: /T30/ });
    const reads = () => calls.filter((c) => c.key === `GET /profiles/${uid(1)}/watch-state`).length;
    const before = reads();
    await act(() => invalidateFor(client, [{ kind: "watch_state", itemId: uid(99) } as never]));
    await new Promise((r) => setTimeout(r, 50));
    expect(reads()).toBe(before);
    await act(() => invalidateFor(client, [{ kind: "watch_state", itemId: uid(30) } as never]));
    await waitFor(() => expect(reads()).toBe(before + 1));
  });

  it("reads the library list again only for the library, never for watching", async () => {
    const { client } = renderApp("/movies", movies());
    await screen.findByRole("link", { name: /T30/ });
    const lists = () => calls.filter((c) => c.key === "GET /items").length;
    const before = lists();
    await act(() => invalidateFor(client, [{ kind: "watch_state", itemId: uid(30) } as never]));
    await new Promise((r) => setTimeout(r, 50));
    expect(lists()).toBe(before);
  });

  it("opens on a sort and filters from the address, and the sort wins over the remembered one", async () => {
    localStorage.setItem(`rabbit-ears.sort.${uid(1)}.movies`, "Released");
    renderApp("/movies?sort=Title&unwatched=1", movies());
    await screen.findByText("No movies match.");
    expect(screen.getByRole("button", { name: /^Sort: Title/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unwatched" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("has no In progress filter: an address that asks for it filters nothing, and its first change drops it", async () => {
    const user = userEvent.setup();
    renderApp("/movies?inProgress=1", movies());
    await screen.findByRole("link", { name: /T30/ });
    expect(screen.queryByRole("button", { name: "In progress" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Filter, 1 on" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Unwatched" }));
    expect(location.search).toBe("?unwatched=1");
  });
});

describe("the For pick", () => {
  // A server's answers for an adult who does or does not hide kids’ content.
  const library = (hide: boolean) => {
    const rated = (id: number, name: string, kidsContent: boolean, shownAudience: string) => ({
      ...item(id, "movie", { parsedTitle: name, shownAudience }),
      kidsContent,
    });
    const movies = [
      rated(30, "Cars", true, "kids"),
      rated(31, "Marked", true, "kids"),
      rated(32, "Family PG", false, "everyone"),
      rated(33, "Not for kids", false, "adults"),
    ];
    return tv(1, {
      "GET /me": {
        ...me(1),
        profiles: [
          acct(1, "Helga", "adult", { hasPin: true, hideKidsContent: hide }),
          acct(2, "Jason", "kid"),
        ],
      },
      "GET /items": (_: unknown, u: URL) => {
        if (u.searchParams.get("kind") !== "movie") return page([]);
        const only = u.searchParams.get("kidsContent") === "true";
        // Comedy holds Cars (kids) and Not for kids (adults).
        const comedy = u.searchParams.get("genreId") === uid(3) ? [uid(30), uid(33)] : undefined;
        return page(
          movies.filter(
            (m) =>
              (only ? m.kidsContent : !hide || !m.kidsContent) &&
              (!comedy || comedy.includes(m.id)),
          ),
        );
      },
      "GET /genres": page([{ id: uid(3), name: "Comedy" }]),
    });
  };
  const chooseFor = async (user: ReturnType<typeof userEvent.setup>, label: string) => {
    await user.click(screen.getByRole("button", { name: /^For/ }));
    await user.click(
      within(screen.getByRole("menu", { name: "For" })).getByRole("menuitemradio", { name: label }),
    );
  };

  it("filters by the server's shownAudience, not by rating, when Hide is off", async () => {
    const user = userEvent.setup();
    renderApp("/movies", library(false));
    await screen.findByRole("link", { name: /Cars/ });
    expect(names()).toEqual(["Cars", "Family PG", "Marked", "Not for kids"]);
    await user.click(screen.getByRole("button", { name: /^For/ }));
    expect(
      within(screen.getByRole("menu", { name: "For" }))
        .getAllByRole("menuitemradio")
        .map((e) => e.textContent),
    ).toEqual(["Anyone", "Adults", "Everyone", "Kids"]);
    await user.keyboard("{Escape}");
    await chooseFor(user, "Kids");
    await waitFor(() => expect(names()).toEqual(["Cars", "Marked"]));
    expect(screen.getByRole("button", { name: /^For/ }).textContent).toBe("For: Kids");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^For/ }));
    await chooseFor(user, "Everyone");
    await waitFor(() => expect(names()).toEqual(["Family PG"]));
    await chooseFor(user, "Adults");
    await waitFor(() => expect(names()).toEqual(["Not for kids"]));
    await chooseFor(user, "Anyone");
    await waitFor(() => expect(names()).toHaveLength(4));
    expect(calls.some((c) => c.query.includes("kidsContent"))).toBe(false);
  });

  it("shows kids' titles under the Kids pick when Hide is on, and keeps them out of the other views", async () => {
    const user = userEvent.setup();
    renderApp("/movies", library(true));
    await screen.findByRole("link", { name: /Not for kids/ });
    expect(names()).toEqual(["Family PG", "Not for kids"]);
    expect(calls.some((c) => c.query.includes("kidsContent"))).toBe(false);
    await chooseFor(user, "Kids");
    await waitFor(() => expect(names()).toEqual(["Cars", "Marked"]));
    await chooseFor(user, "Everyone");
    await waitFor(() => expect(names()).toEqual(["Family PG"]));
    await chooseFor(user, "Anyone");
    await waitFor(() => expect(names()).toEqual(["Family PG", "Not for kids"]));
  });

  it("opens on For Kids from the address when Hide is on, combined with the others", async () => {
    renderApp("/movies?for=kids&unwatched=1", library(true));
    await screen.findByRole("link", { name: /Cars/ });
    expect(names()).toEqual(["Cars", "Marked"]);
  });

  it("maps an old kids=1 link to For Kids", async () => {
    renderApp("/movies?kids=1", library(true));
    await screen.findByRole("link", { name: /Cars/ });
    expect(names()).toEqual(["Cars", "Marked"]);
    expect(screen.getByRole("button", { name: /^For/ }).textContent).toBe("For: Kids");
  });

  it.each([true, false])("combines with Genre when Hide is %s", async (hide) => {
    const user = userEvent.setup();
    renderApp("/movies", library(hide));
    await screen.findByRole("link", { name: /Not for kids/ });
    await user.click(screen.getByRole("button", { name: /^Genre/ }));
    await user.click(screen.getByRole("menuitemradio", { name: "Comedy" }));
    await chooseFor(user, "Kids");
    await waitFor(() => expect(names()).toEqual(["Cars"]));
    await chooseFor(user, "Adults");
    await waitFor(() => expect(names()).toEqual(["Not for kids"]));
    expect(location.search).toBe(`?genre=${uid(3)}&for=adults`);
  });
});

describe("sorting", () => {
  const trio = [
    item(40, "movie", { parsedTitle: "Bravo", parsedYear: 2001, addedAt: "2026-01-02T00:00:00Z" }),
    item(41, "movie", { parsedTitle: "Alpha", parsedYear: 1999, addedAt: "2026-01-03T00:00:00Z" }),
    item(42, "movie", {
      parsedTitle: "Charlie",
      parsedYear: 2010,
      addedAt: "2026-01-01T00:00:00Z",
    }),
  ];
  const library = (extra = {}) =>
    tv(1, {
      "GET /items": (_: unknown, u: URL) =>
        page(u.searchParams.get("kind") === "movie" ? trio : []),
      [`GET /profiles/${uid(1)}/watch-state`]: page([
        {
          itemId: uid(40),
          positionMs: 0,
          watched: true,
          playCount: 1,
          changedAt: ts,
          lastPlayedAt: "2026-02-01T00:00:00Z",
        },
        {
          itemId: uid(42),
          positionMs: 0,
          watched: true,
          playCount: 1,
          changedAt: ts,
          lastPlayedAt: "2026-03-01T00:00:00Z",
        },
      ]),
      ...extra,
    });
  const order = () => [...document.querySelectorAll(".grid .poster b")].map((b) => b.textContent);

  it("lists the newest first, then by the sort chosen, which this profile remembers", async () => {
    const user = userEvent.setup();
    renderApp("/movies", library());
    await screen.findByRole("link", { name: /Alpha/ });
    expect(order()).toEqual(["Alpha", "Bravo", "Charlie"]);
    const sort = async (label: string) => {
      await user.click(screen.getByRole("button", { name: /^Sort:/ }));
      await user.click(screen.getByRole("menuitemradio", { name: label }));
    };
    await sort("Title");
    await waitFor(() => expect(order()).toEqual(["Alpha", "Bravo", "Charlie"]));
    expect(location.search).toBe("?sort=Title");
    await sort("Released");
    await waitFor(() => expect(order()).toEqual(["Charlie", "Bravo", "Alpha"]));
    await sort("Last watched");
    await waitFor(() => expect(order()).toEqual(["Charlie", "Bravo", "Alpha"]));
    expect(localStorage.getItem(`rabbit-ears.sort.${uid(1)}.movies`)).toBe("Last watched");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Sort:/ }));
    await sort("Recently added");
    await waitFor(() => expect(order()).toEqual(["Alpha", "Bravo", "Charlie"]));
    expect(location.search).toBe("");
  });

  it("opens on this profile's remembered sort", async () => {
    localStorage.setItem(`rabbit-ears.sort.${uid(1)}.movies`, "Released");
    renderApp("/movies", library());
    await screen.findByRole("link", { name: /Alpha/ });
    expect(order()).toEqual(["Charlie", "Bravo", "Alpha"]);
  });
});

describe("favorites", () => {
  it("filters to the favorites of the grid's own kind", async () => {
    const user = userEvent.setup();
    renderApp(
      "/movies",
      tv(1, {
        "GET /items": (_: unknown, u: URL) =>
          page(
            u.searchParams.get("kind") === "movie" ? [item(50, "movie"), item(51, "movie")] : [],
          ),
        [`GET /profiles/${uid(1)}/favorites`]: page([
          { itemId: uid(51), kind: "movie", createdAt: ts },
        ]),
      }),
    );
    await screen.findByRole("link", { name: /T50/ });
    await user.click(screen.getByRole("button", { name: "Favorites" }));
    await waitFor(() => expect(names()).toEqual(["T51"]));
    expect(location.search).toBe("?favorites=1");
    expect(calls.find((c) => c.key.endsWith("/favorites"))!.query).toContain("kind=movie");
  });
});

describe("the Filter menu", () => {
  const library = () =>
    tv(1, {
      "GET /items": (_: unknown, u: URL) =>
        page(u.searchParams.get("kind") === "movie" ? [item(60, "movie")] : []),
      "GET /genres": page([{ id: uid(3), name: "Comedy" }]),
    });

  it("toggles as checkbox rows and stays open, with a Genre sub-level and Clear all", async () => {
    const user = userEvent.setup();
    renderApp("/movies", library());
    await screen.findByRole("link", { name: /T60/ });
    const filter = screen.getByRole("button", { name: "Filter" });
    await user.click(filter);
    const menu = screen.getByRole("menu", { name: "Filter" });
    const row = (name: string | RegExp) => within(menu).getByRole("menuitemcheckbox", { name });
    expect(within(menu).queryByRole("menuitemcheckbox", { name: "In progress" })).toBeNull();
    await user.click(row("Unwatched"));
    expect(row("Unwatched").getAttribute("aria-checked")).toBe("true");
    expect(menu.hidden).toBe(false);
    expect(screen.getByRole("button", { name: "Filter, 1 on" })).toBeTruthy();

    await user.click(within(menu).getByRole("menuitem", { name: /^Genre/ }));
    expect(within(menu).getByRole("menuitem", { name: "Genre" })).toBeTruthy();
    await user.click(within(menu).getByRole("menuitemradio", { name: "Comedy" }));
    // Back at the first level, which now names the pick.
    expect(within(menu).getByRole("menuitem", { name: /^Genre\s*Comedy/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Filter, 2 on" })).toBeTruthy();
    expect(location.search).toBe(`?unwatched=1&genre=${uid(3)}`);

    await user.click(within(menu).getByRole("menuitem", { name: "Clear all" }));
    expect(screen.getByRole("button", { name: "Filter" })).toBeTruthy();
    expect(location.search).toBe("");
  });

  it("closes on Escape and returns focus to its button", async () => {
    const user = userEvent.setup();
    renderApp("/movies", library());
    await screen.findByRole("link", { name: /T60/ });
    await user.click(screen.getByRole("button", { name: "Filter" }));
    await user.keyboard("{Escape}");
    const menu = document.querySelector<HTMLElement>('[role=menu][aria-label="Filter"]')!;
    expect(menu.hidden).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Filter" }));
  });
});

describe("the views", () => {
  const station = {
    id: uid(80),
    name: "Late Night",
    kind: "movies",
    mine: true,
    ownerId: uid(1),
    householdId: uid(1),
    playlistId: uid(81),
    order: "playlist",
    visibility: "household",
    timing: "continuous",
    days: [],
    times: [],
    onAir: { status: "off_schedule" },
    createdAt: ts,
    modifiedAt: ts,
  };
  const playlist = (id: number, name: string, extra = {}) => ({
    id: uid(id),
    profileId: uid(1),
    name,
    access: "write",
    kind: "movies",
    itemCount: 3,
    durationMs: 0,
    createdAt: ts,
    modifiedAt: ts,
    ...extra,
  });

  it("lists an adult's playlists, with their badges and who shared them", async () => {
    renderApp(
      "/movies?view=playlists",
      tv(1, {
        [`GET /profiles/${uid(1)}/playlists`]: page([
          playlist(70, "Weekend"),
          playlist(71, "Date night", { shared: true, smart: true, ownerName: "Bea", itemCount: 1 }),
        ]),
      }),
    );
    const weekend = await screen.findByRole("link", { name: /Weekend/ });
    expect(weekend.getAttribute("href")).toBe(`/playlist/${uid(70)}`);
    expect(weekend.textContent).toContain("3 movies");
    const date = screen.getByRole("link", { name: /Date night/ });
    expect(date.textContent).toContain("1 movie");
    expect(date.textContent).toContain("Shared by Bea");
    expect(
      within(date)
        .getAllByRole("img")
        .map((i) => i.getAttribute("aria-label")),
    ).toEqual(["Shared", "Smart Playlist"]);
    expect(screen.getByRole("link", { name: "Playlists" }).getAttribute("aria-current")).toBe(
      "page",
    );
  });

  it("says when there are no playlists", async () => {
    renderApp("/movies?view=playlists", tv(1, { [`GET /profiles/${uid(1)}/playlists`]: page([]) }));
    expect(await screen.findByText("No playlists yet.")).toBeTruthy();
  });

  it("gives a kid a Playlists view only once one is shared with them", async () => {
    const none = () => page([]);
    renderApp("/movies", tv(2, { [`GET /profiles/${uid(2)}/playlists`]: none }));
    await screen.findByRole("navigation", { name: "View" });
    expect(screen.queryByRole("link", { name: "Playlists" })).toBeNull();
    document.body.replaceChildren();
    renderApp(
      "/movies",
      tv(2, { [`GET /profiles/${uid(2)}/playlists`]: page([playlist(72, "Shared one")]) }),
    );
    expect(await screen.findByRole("link", { name: "Playlists" })).toBeTruthy();
  });

  it("lists the stations of the kind, with New station for an adult only", async () => {
    renderApp("/movies?view=stations", tv(1, { "GET /stations": page([station]) }));
    const tile = await screen.findByRole("link", { name: /Late Night/ });
    expect(tile.getAttribute("href")).toBe(`/station/${uid(80)}`);
    expect(calls.find((c) => c.key === "GET /stations")!.query).toContain("kind=movies");
    expect(screen.getByRole("link", { name: "New station" }).getAttribute("href")).toBe(
      "/station-new?kind=movies",
    );
    document.body.replaceChildren();
    renderApp("/movies?view=stations", tv(2, { "GET /stations": page([]) }));
    expect(await screen.findByText("No stations yet.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "New station" })).toBeNull();
  });

  it("lists the collections of Movies, marked by how far through them the profile is", async () => {
    renderApp(
      "/movies?view=collections",
      tv(1, {
        "GET /collections": page([
          {
            id: uid(90),
            name: "Alien",
            tmdbId: 1,
            movieCount: 4,
            unwatchedCount: 4,
            inProgress: false,
            createdAt: ts,
            modifiedAt: ts,
          },
        ]),
      }),
    );
    const tile = await screen.findByRole("link", { name: /Alien/ });
    expect(tile.getAttribute("href")).toBe(`/collection/${uid(90)}`);
    expect(tile.textContent).toContain("4 movies");
    expect(within(tile).getByRole("img", { name: "Unwatched", hidden: true })).toBeTruthy();
  });

  it("offers TV no Collections view", async () => {
    renderApp("/tv", tv());
    await screen.findByRole("navigation", { name: "View" });
    expect(screen.queryByRole("link", { name: "Collections" })).toBeNull();
  });
});

describe("selection", () => {
  const library = (active = 1, extra = {}) =>
    tv(active, {
      "GET /items": (_: unknown, u: URL) =>
        page(
          u.searchParams.get("kind") === "movie"
            ? [item(60, "movie"), item(61, "movie"), item(62, "movie")]
            : [],
        ),
      ...extra,
    });
  const bar = () => screen.getByRole("toolbar", { name: "Selection" });
  // A poster is a link, and an option while selecting.
  const poster = (n: number) => screen.getByText(`T${n}`).closest("a")!;
  const selected = (n: number) => poster(n).getAttribute("aria-selected");

  it("starts from a poster's checkbox, picks by click, takes a Shift range and marks watched in one request", async () => {
    const user = userEvent.setup();
    renderApp("/movies", library(1, { [`PUT /profiles/${uid(1)}/watch-state/batch`]: none }));
    await screen.findByRole("link", { name: /T60/ });
    expect(screen.queryByRole("toolbar", { name: "Selection" })).toBeNull();
    // Out of selection mode a poster is a link.
    expect(poster(60).getAttribute("role")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Select T60" }));
    expect(within(bar()).getByRole("status").textContent).toBe("1 selected");
    expect(selected(60)).toBe("true");
    expect(selected(61)).toBe("false");
    expect(poster(60).getAttribute("role")).toBe("option");
    expect(screen.getByRole("listbox").getAttribute("aria-multiselectable")).toBe("true");
    expect(document.activeElement).toBe(poster(60));

    await user.click(poster(61));
    expect(selected(61)).toBe("true");
    await user.click(poster(61));
    expect(selected(61)).toBe("false");
    // A click selects instead of opening.
    expect(location.pathname).toBe("/movies");
    await user.keyboard("{Shift>}");
    await user.click(poster(62));
    await user.keyboard("{/Shift}");
    expect([60, 61, 62].map(selected)).toEqual(["true", "true", "true"]);
    expect(within(bar()).getByRole("status").textContent).toBe("3 selected");

    await user.click(within(bar()).getByRole("button", { name: "Mark as watched" }));
    await waitFor(() => expect(screen.queryByRole("toolbar", { name: "Selection" })).toBeNull());
    const put = calls.filter((c) => c.key === `PUT /profiles/${uid(1)}/watch-state/batch`);
    expect(put).toHaveLength(1);
    expect(put[0].body).toEqual({ itemIds: [uid(60), uid(61), uid(62)], watched: true });
  });

  it("leaves with Escape and with Done, and selects every title with Cmd-A", async () => {
    const user = userEvent.setup();
    renderApp("/movies", library());
    await screen.findByRole("link", { name: /T60/ });
    const select = () => screen.getByRole("button", { name: "Select" });
    await user.click(select());
    expect(screen.queryByRole("button", { name: "Select" })).toBeNull();
    await user.keyboard("{Meta>}a{/Meta}");
    expect(within(bar()).getByRole("status").textContent).toBe("3 selected");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("toolbar", { name: "Selection" })).toBeNull();
    expect(select()).toBeTruthy();

    await user.click(select());
    expect(document.activeElement).toBe(poster(60));
    await user.click(within(bar()).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("toolbar", { name: "Selection" })).toBeNull();
    // Focus returns to Select when it was on the bar.
    expect(document.activeElement).toBe(select());
  });

  it("leaves Cmd-A to a text field while selecting", async () => {
    const user = userEvent.setup();
    renderApp("/movies", library());
    await screen.findByRole("link", { name: /T60/ });
    await user.click(screen.getByRole("button", { name: "Select" }));
    await user.click(screen.getByRole("searchbox", { name: "Search" }));
    await user.keyboard("{Meta>}a{/Meta}");
    expect(within(bar()).getByRole("status").textContent).toBe("0 selected");
  });

  it("disables the actions until something is picked", async () => {
    const user = userEvent.setup();
    renderApp("/movies", library());
    await screen.findByRole("link", { name: /T60/ });
    await user.click(screen.getByRole("button", { name: "Select" }));
    expect(
      (within(bar()).getByRole("button", { name: "Mark as watched" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect((within(bar()).getByRole("button", { name: "For" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("sets who the picks are for in one request", async () => {
    const user = userEvent.setup();
    renderApp("/movies", library(1, { "PUT /items/audience/batch": none }));
    await screen.findByRole("link", { name: /T60/ });
    await user.click(screen.getByRole("button", { name: "Select T60" }));
    await user.click(poster(61));
    await user.click(within(bar()).getByRole("button", { name: "For" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Kids" }));
    await waitFor(() => expect(screen.queryByRole("toolbar", { name: "Selection" })).toBeNull());
    expect(calls.find((c) => c.key === "PUT /items/audience/batch")!.body).toEqual({
      itemIds: [uid(60), uid(61)],
      audience: "kids",
    });
  });

  it("offers a kid only marking watched", async () => {
    const user = userEvent.setup();
    renderApp("/movies", library(2));
    await screen.findByRole("link", { name: /T60/ });
    await user.click(screen.getByRole("button", { name: "Select" }));
    expect(
      within(bar())
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Mark as watched", "Mark as unwatched", "Done"]);
  });

  it("keeps the selection and says why when a request fails", async () => {
    const user = userEvent.setup();
    renderApp(
      "/movies",
      library(1, {
        [`PUT /profiles/${uid(1)}/watch-state/batch`]: () =>
          new Response(JSON.stringify({ code: "boom", message: "Server said no" }), {
            status: 500,
            headers: { "content-type": "application/json" },
          }),
      }),
    );
    await screen.findByRole("link", { name: /T60/ });
    await user.click(screen.getByRole("button", { name: "Select T60" }));
    await user.click(within(bar()).getByRole("button", { name: "Mark as unwatched" }));
    expect(await screen.findByText("Server said no")).toBeTruthy();
    expect(within(bar()).getByRole("status").textContent).toBe("1 selected");
  });

  it("leaves modifier clicks on posters to the browser outside selection mode", async () => {
    renderApp("/movies", library());
    await screen.findByRole("link", { name: /T60/ });
    const click = fireEvent.click(poster(60), { ctrlKey: true });
    // Nothing prevented the default, so the browser opens its tab.
    expect(click).toBe(true);
    expect(screen.queryByRole("toolbar", { name: "Selection" })).toBeNull();
  });
});
