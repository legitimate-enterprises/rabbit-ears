// Discover: the rows and search, a title's page with Request, and the caller's own requests.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, json, me, none, page, renderApp, shell, ts, until } from "../test-support";

const ATTRIBUTION = {
  provider: "TMDB",
  text: "This product uses the TMDB API but is not endorsed or certified by TMDB.",
  url: "https://www.themoviedb.org",
};

const title = (n: number, kind = "movie", extra = {}) => ({
  kind,
  tmdbId: n,
  title: `Title ${n}`,
  releaseDate: "2026-11-21",
  ...extra,
});

const FEEDS = [
  ["trending", "Trending"],
  ["popular_movies", "Popular movies"],
  ["popular_shows", "Popular shows"],
  ["upcoming_movies", "Upcoming movies"],
  ["upcoming_shows", "Upcoming shows"],
] as const;

/** The five rows, each holding the titles given for its feed id (a plain movie when none). */
const rows = (by: Record<string, object[]> = {}) => ({
  rows: FEEDS.map(([id], i) => ({ id, titles: by[id] ?? [title(100 + i)] })),
});

const request = (extra = {}) => ({
  id: uid(70),
  kind: "movie",
  tmdbId: 1,
  title: "Title 1",
  releaseDate: "2026-11-21",
  status: "pending",
  seasons: [],
  mine: true,
  createdAt: ts,
  modifiedAt: ts,
  ...extra,
});

const open = (path: string, extra = {}, asKid = false) =>
  renderApp(
    path,
    shell({
      "GET /me": asKid ? me(2) : me(1, { requests: true }),
      "GET /attribution": ATTRIBUTION,
      [`GET /profiles/${uid(1)}/home`]: { rows: [] },
      ...extra,
    }),
  );

const details = (n: number, kind = "movie", extra = {}) => ({
  ...title(n, kind),
  overview: "A lighthouse keeper's daughter returns.",
  runtimeMinutes: 124,
  genres: ["Drama", "Mystery"],
  seasons: [],
  ...extra,
});

const season = (number: number, extra = {}) => ({
  number,
  name: `Season ${number}`,
  episodes: 8,
  airDate: `${2020 + number}-01-01`,
  available: false,
  requested: false,
  ...extra,
});

const err = (code: string, message: string, status: number) => () =>
  json({ code, message }, status);

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("Discover access", () => {
  it("offers Discover in the profile menu while requests are on", async () => {
    open("/");
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: /Helga/ }));
    const items = screen.getAllByRole("menuitem").map((m) => m.textContent);
    expect(items).toEqual(["Switch profile", "Preferences", "Discover", "Admin", "Sign out"]);
    expect(screen.getByRole("menuitem", { name: "Discover" }).getAttribute("href")).toBe(
      "/discover",
    );
  });

  it("does not offer it when requests are off", async () => {
    renderApp("/", shell({ [`GET /profiles/${uid(1)}/home`]: { rows: [] } }));
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: /Helga/ }));
    expect(screen.queryByRole("menuitem", { name: "Discover" })).toBeNull();
  });

  it.each(["/discover", "/discover/requests", "/discover/movie/1", "/discover/show/1"])(
    "sends %s to Home while requests are off",
    async (path) => {
      renderApp(path, shell({ [`GET /profiles/${uid(1)}/home`]: { rows: [] } }));
      await until(() => location.pathname === "/" && calls.some((c) => /\/home$/.test(c.key)));
      expect(calls.some((c) => c.key.startsWith("GET /discover"))).toBe(false);
    },
  );

  it("sends a kid to Home", async () => {
    open("/discover", { [`GET /profiles/${uid(2)}/home`]: { rows: [] } }, true);
    await until(() => location.pathname === "/");
  });
});

describe("Discover rows", () => {
  it("shows the five rows, each under its title, with view tabs", async () => {
    open("/discover", { "GET /discover": rows() });
    await screen.findByRole("region", { name: "Trending" });
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(
      FEEDS.map(([, label]) => label),
    );
    const tabs = screen.getByRole("navigation", { name: "View" });
    expect(within(tabs).getByRole("link", { name: "Browse" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(within(tabs).getByRole("link", { name: "My requests" }).getAttribute("href")).toBe(
      "/discover/requests",
    );
  });

  it("links a title to its page, and one in the library to the library's, reading Available", async () => {
    open("/discover", {
      "GET /discover": rows({
        trending: [
          title(1, "movie"),
          title(2, "show", { itemId: uid(20) }),
          title(3, "movie", { itemId: uid(30) }),
        ],
      }),
    });
    const row = await screen.findByRole("region", { name: "Trending" });
    const href = (name: RegExp) => within(row).getByRole("link", { name }).getAttribute("href");
    expect(href(/Title 1/)).toBe("/discover/movie/1");
    expect(href(/Title 2/)).toBe(`/show/${uid(20)}`);
    expect(href(/Title 3/)).toBe(`/movie/${uid(30)}`);
    expect(within(row).getByRole("link", { name: /Title 3/ }).textContent).toContain("Available");
    expect(within(row).getByRole("link", { name: /Title 1/ }).textContent).not.toMatch(
      /Available|Requested/,
    );
    expect(screen.queryByText(/In library/i)).toBeNull();
  });

  it("marks a requested title with its status label", async () => {
    const asked = (status: string, n: number) =>
      title(n, "movie", { request: { id: uid(70 + n), status, mine: true } });
    open("/discover", {
      "GET /discover": rows({
        trending: [
          asked("pending", 1),
          asked("approved", 2),
          asked("processing", 3),
          asked("failed", 4),
          asked("declined", 5),
          asked("available", 6),
        ],
      }),
    });
    const row = await screen.findByRole("region", { name: "Trending" });
    const label = (n: number) =>
      within(row).getByRole("link", { name: new RegExp(`Title ${n}`) }).textContent;
    expect(label(1)).toContain("Requested");
    expect(label(2)).toContain("Approved");
    expect(label(3)).toContain("Processing");
    expect(label(4)).toContain("Failed");
    expect(label(5)).toContain("Declined");
    expect(label(6)).toContain("Available");
  });

  it("shows TMDB's attribution, with a link to it, at the foot", async () => {
    open("/discover", { "GET /discover": rows() });
    expect(await screen.findByText(new RegExp(ATTRIBUTION.text))).toBeTruthy();
    expect(screen.getByRole("link", { name: "TMDB" }).getAttribute("href")).toBe(ATTRIBUTION.url);
  });
});

describe("Discover search", () => {
  const found = (...titles: object[]) => ({ titles, page: 1, pages: 1 });

  it("searches after the debounce, keeps the query in ?q=, and never goes to /search", async () => {
    const user = userEvent.setup();
    open("/discover", {
      "GET /discover": rows(),
      "GET /discover/search": found(title(1, "movie"), title(2, "show", { itemId: uid(20) })),
    });
    const box = await screen.findByRole("searchbox", { name: "Search Discover" });
    await user.type(box, "lan");
    await screen.findByRole("region", { name: "Movies" }, { timeout: 2000 });
    expect(calls.filter((c) => c.key === "GET /discover/search").map((c) => c.query)).toEqual([
      "?q=lan",
    ]);
    expect(location.pathname).toBe("/discover");
    expect(location.search).toBe("?q=lan");
    expect(calls.some((c) => c.key === "GET /search")).toBe(false);
    // Results replace the rows; movies and TV are grouped.
    expect(screen.queryByRole("region", { name: "Trending" })).toBeNull();
    expect(
      within(screen.getByRole("region", { name: "TV" }))
        .getByRole("link", { name: /Title 2/ })
        .getAttribute("href"),
    ).toBe(`/show/${uid(20)}`);
    // The box keeps its focus and text.
    expect(document.activeElement).toBe(box);
    expect((box as HTMLInputElement).value).toBe("lan");
  });

  it("searches for the query in the address", async () => {
    open("/discover?q=lantern", { "GET /discover/search": found() });
    expect(await screen.findByText("Nothing matches “lantern”.")).toBeTruthy();
    expect(
      (screen.getByRole("searchbox", { name: "Search Discover" }) as HTMLInputElement).value,
    ).toBe("lantern");
    expect(calls.some((c) => c.key === "GET /discover")).toBe(false);
  });

  it("shows a failed search's error and keeps the box working", async () => {
    const user = userEvent.setup();
    let fail = true;
    open("/discover?q=lantern", {
      "GET /discover/search": () =>
        fail
          ? json({ code: "upstream_unavailable", message: "TMDB cannot be asked" }, 503)
          : found(title(1)),
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Search is unavailable right now. Try again in a moment.",
    );
    fail = false;
    const box = screen.getByRole("searchbox", { name: "Search Discover" });
    await user.type(box, "s");
    await screen.findByRole("link", { name: /Title 1/ }, { timeout: 2000 });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(calls.filter((c) => c.key === "GET /discover/search").pop()!.query).toBe("?q=lanterns");
  });

  it("returns to the rows when the box is cleared", async () => {
    const user = userEvent.setup();
    open("/discover?q=lantern", {
      "GET /discover": rows(),
      "GET /discover/search": found(title(1)),
    });
    const box = await screen.findByRole("searchbox", { name: "Search Discover" });
    await screen.findByRole("region", { name: "Movies" });
    await user.clear(box);
    await screen.findByRole("region", { name: "Trending" }, { timeout: 2000 });
    expect(location.search).toBe("");
  });
});

describe("Discover movie page", () => {
  const route = "GET /discover/movies/1";

  it("asks for the movie, and replaces Request with Requested", async () => {
    const user = userEvent.setup();
    open("/discover/movie/1", {
      [route]: details(1),
      "POST /requests": request(),
    });
    expect(await screen.findByRole("heading", { name: "Title 1 (2026)" })).toBeTruthy();
    expect(screen.getByText("2h 4m")).toBeTruthy();
    expect(screen.getByText("Drama, Mystery")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Discover/ }).getAttribute("href")).toBe("/discover");
    await user.click(screen.getByRole("button", { name: "Request" }));
    await screen.findByText("Requested");
    expect(screen.queryByRole("button", { name: "Request" })).toBeNull();
    expect(calls.find((c) => c.key === "POST /requests")!.body).toEqual({
      kind: "movie",
      tmdbId: 1,
    });
  });

  it("shows the status of a request, with its reason", async () => {
    open("/discover/movie/1", {
      [route]: details(1, "movie", { request: { id: uid(70), status: "declined", mine: false } }),
      [`GET /requests/${uid(70)}`]: request({ status: "declined", reason: "Better edition soon." }),
    });
    expect(await screen.findByText("Declined")).toBeTruthy();
    expect(await screen.findByText("Better edition soon.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Request" })).toBeNull();
  });

  it("links a title in the library to its page, reading Available", async () => {
    open("/discover/movie/1", { [route]: details(1, "movie", { itemId: uid(10) }) });
    const link = await screen.findByRole("link", { name: /Available/ });
    expect(link.getAttribute("href")).toBe(`/movie/${uid(10)}`);
    expect(screen.queryByRole("button", { name: "Request" })).toBeNull();
  });

  it("asks again for a movie that has left the library", async () => {
    open("/discover/movie/1", {
      [route]: details(1, "movie", { request: { id: uid(70), status: "available", mine: true } }),
    });
    expect(await screen.findByRole("button", { name: "Request" })).toBeTruthy();
  });

  it.each([
    ["available", "This title is already in the library."],
    ["request_declined", "This title’s request was declined."],
  ])("says what a 409 %s means", async (code, message) => {
    const user = userEvent.setup();
    open("/discover/movie/1", {
      [route]: details(1),
      "POST /requests": err(code, "conflict", 409),
    });
    await user.click(await screen.findByRole("button", { name: "Request" }));
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(screen.getByRole("button", { name: "Request" })).toBeTruthy();
  });

  it("shows the attribution at the foot", async () => {
    open("/discover/movie/1", { [route]: details(1) });
    expect(await screen.findByText(new RegExp(ATTRIBUTION.text))).toBeTruthy();
  });
});

describe("Discover show page", () => {
  const route = "GET /discover/shows/5";
  const show = (extra = {}) =>
    details(5, "show", {
      seasons: [
        season(1, { available: true }),
        season(2, { requested: true }),
        season(3),
        season(4),
      ],
      ...extra,
    });

  it("locks seasons the library has or a request holds, and sends only the new ones", async () => {
    const user = userEvent.setup();
    open("/discover/show/5", {
      [route]: show({ request: { id: uid(70), status: "pending", mine: true } }),
      "POST /requests": request({
        kind: "show",
        tmdbId: 5,
        seasons: [
          { number: 2, available: false },
          { number: 3, available: false },
          { number: 4, available: false },
        ],
      }),
    });
    const box = async (n: number) =>
      (await screen.findByRole("checkbox", {
        name: new RegExp(`Season ${n}`),
      })) as HTMLInputElement;
    for (const n of [1, 2]) {
      const c = await box(n);
      expect([c.checked, c.disabled]).toEqual([true, true]);
    }
    for (const n of [3, 4]) {
      const c = await box(n);
      expect([c.checked, c.disabled]).toEqual([false, false]);
    }
    const seasons = screen.getByRole("region", { name: "Seasons" });
    expect(within(seasons).getByText("Available")).toBeTruthy();
    expect(within(seasons).getByText("Requested")).toBeTruthy();
    const go = screen.getByRole("button", { name: "Request" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    await user.click(await box(4));
    await user.click(await box(3));
    expect(go.disabled).toBe(false);
    await user.click(go);
    await waitFor(() => expect(calls.some((c) => c.key === "POST /requests")).toBe(true));
    expect(calls.find((c) => c.key === "POST /requests")!.body).toEqual({
      kind: "show",
      tmdbId: 5,
      seasons: [3, 4],
    });
    // The requested seasons lock, and nothing is left to ask for.
    await waitFor(async () => expect((await box(4)).disabled).toBe(true));
    expect((screen.getByRole("button", { name: "Request" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("says what a 409 request_declined means", async () => {
    const user = userEvent.setup();
    open("/discover/show/5", {
      [route]: show(),
      "POST /requests": err("request_declined", "conflict", 409),
    });
    await user.click(await screen.findByRole("checkbox", { name: /Season 3/ }));
    await user.click(screen.getByRole("button", { name: "Request" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This title’s request was declined.",
    );
  });
});

describe("My requests", () => {
  const mine = [
    request({
      id: uid(71),
      title: "Salt Harbor",
      kind: "show",
      tmdbId: 5,
      status: "processing",
      seasons: [
        { number: 1, available: true },
        { number: 2, available: false },
        { number: 3, available: false },
      ],
    }),
    request({
      id: uid(72),
      title: "Nine Winters",
      tmdbId: 6,
      status: "declined",
      reason: "Better edition soon.",
    }),
    request({ id: uid(73), title: "Quiet Machines", tmdbId: 7, status: "pending" }),
  ];

  it("lists the caller's requests with status, reason and seasons available", async () => {
    open("/discover/requests", { "GET /requests": page(mine) });
    const rowOf = async (name: string) =>
      (await screen.findByRole("link", { name })).closest("li") as HTMLElement;
    const shown = await rowOf("Salt Harbor");
    expect(shown.textContent).toContain("Processing");
    expect(shown.textContent).toContain("1 of 3 seasons available");
    expect(within(shown).getByRole("link", { name: "Salt Harbor" }).getAttribute("href")).toBe(
      "/discover/show/5",
    );
    const declined = await rowOf("Nine Winters");
    expect(declined.textContent).toContain("Declined");
    expect(declined.textContent).toContain("Better edition soon.");
    expect((await rowOf("Quiet Machines")).textContent).toContain("Requested");
    expect(calls.find((c) => c.key === "GET /requests")!.query).toBe("?mine=true");
    const tabs = screen.getByRole("navigation", { name: "View" });
    expect(
      within(tabs).getByRole("link", { name: "My requests" }).getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.getAllByRole("button", { name: "Withdraw" })).toHaveLength(3);
    expect(screen.getByText(new RegExp(ATTRIBUTION.text))).toBeTruthy();
  });

  it("withdraws a request and removes its row", async () => {
    const user = userEvent.setup();
    open("/discover/requests", {
      "GET /requests": page(mine),
      [`DELETE /requests/${uid(73)}`]: none,
    });
    const row = (await screen.findByRole("link", { name: "Quiet Machines" })).closest("li")!;
    await user.click(within(row).getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(screen.queryByRole("link", { name: "Quiet Machines" })).toBeNull());
    expect(calls.some((c) => c.key === `DELETE /requests/${uid(73)}`)).toBe(true);
    expect(screen.getByRole("link", { name: "Nine Winters" })).toBeTruthy();
  });

  it("says when there are none", async () => {
    open("/discover/requests", { "GET /requests": page([]) });
    expect(await screen.findByText("You have not requested anything yet.")).toBeTruthy();
  });
});
