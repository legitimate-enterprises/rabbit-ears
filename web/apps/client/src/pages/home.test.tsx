// Home: the hero and its Also in progress, rows playing inside their containers, tile marks,
// and refreshing only the watching rows when only watching changed.
import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { AGGREGATE_MS } from "../live";
import { acct, calls, item, me, renderApp, shell, ts, until } from "../test-support";

const named = (id: number, kind: string, name: string, extra = {}) =>
  item(id, kind, { parsedTitle: name, metadata: { runtimeMinutes: 100 }, ...extra });
const state = (id: number, positionMs: number, editionId?: string, watched = false) => ({
  itemId: uid(id),
  watched,
  positionMs,
  editionId,
});
const video = (id: number, title: string, positionMs = 0) => ({
  id: uid(id),
  libraryId: uid(2),
  channelId: uid(3),
  channelTitle: "Chan",
  title,
  watched: false,
  positionMs,
  durationMs: 600_000,
  addedAt: ts,
});
const playlist = { id: uid(50), name: "MCU Chronological" };
const plProgress = (index: number, count = 27) => ({
  playlistId: uid(50),
  status: "resuming",
  index,
  count,
  startedAt: ts,
  changedAt: ts,
});
const collection = { id: uid(60), name: "Dune Saga" };
const coProgress = (index: number, count = 3) => ({
  collectionId: uid(60),
  status: "resuming",
  index,
  count,
  startedAt: ts,
  changedAt: ts,
});
const inPlaylist = (e: object) => ({ ...e, playlist, playlistProgress: plProgress(3) });
const inCollection = (e: object) => ({ ...e, collection, collectionProgress: coProgress(1) });
const watching = (...entries: unknown[]) => ({ kind: "continue_watching", entries });
const nextUp = (...entries: unknown[]) => ({ kind: "next_up", entries });

const home = (rows: unknown[], extra = {}) =>
  renderApp("/", shell({ [`GET /profiles/${uid(1)}/home`]: { rows }, ...extra }));
const lines = () => [...document.querySelectorAll(".hero-tile p.line")].map((p) => p.textContent);
const hero = (name: string) =>
  within(document.querySelector<HTMLElement>(".hero-tile")!).getByRole("link", { name });

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("Continue watching in a container", () => {
  it("resumes a playlist's item inside the playlist and names its place under the time left", async () => {
    home([
      watching(inPlaylist({ item: named(10, "movie", "Iron Man"), watchState: state(10, 60_000) })),
    ]);
    await screen.findByRole("heading", { level: 1, name: "Iron Man" });
    expect(lines()).toEqual(["1h 39m left", "4 of 27 in MCU Chronological"]);
    expect(hero("Resume").getAttribute("href")).toBe(`/play/${uid(10)}?playlist=${uid(50)}&n=3`);
    expect(hero("Details").getAttribute("href")).toBe(`/movie/${uid(10)}`);
  });

  it("resumes a collection's movie inside the collection, in the edition its position is in", async () => {
    home([
      watching(
        inCollection({ item: named(10, "movie", "Dune"), watchState: state(10, 60_000, uid(9)) }),
      ),
    ]);
    await screen.findByRole("heading", { level: 1, name: "Dune" });
    expect(lines()[1]).toBe("2 of 3 in Dune Saga");
    expect(hero("Resume").getAttribute("href")).toBe(
      `/play/${uid(10)}?collection=${uid(60)}&edition=${uid(9)}`,
    );
  });

  it("leaves a playlist's edition to the player", async () => {
    home([
      watching(
        inPlaylist({ item: named(10, "movie", "Iron Man"), watchState: state(10, 60_000, uid(9)) }),
      ),
    ]);
    await screen.findByRole("heading", { level: 1, name: "Iron Man" });
    expect(hero("Resume").getAttribute("href")).toBe(`/play/${uid(10)}?playlist=${uid(50)}&n=3`);
  });

  it("plays a YouTube playlist's video inside the playlist", async () => {
    home([watching(inPlaylist({ video: video(20, "Talk", 30_000) }))]);
    await screen.findByRole("heading", { level: 1, name: "Talk" });
    expect(lines()[1]).toBe("4 of 27 in MCU Chronological");
    expect(hero("Resume").getAttribute("href")).toBe(`/play/${uid(20)}?playlist=${uid(50)}&n=3`);
    expect(hero("Details").getAttribute("href")).toBe(`/video/${uid(20)}`);
  });

  it("plays Also in progress rows inside their containers, without the place line", async () => {
    home([
      watching(
        { item: named(10, "movie", "Plain"), watchState: state(10, 60_000) },
        inPlaylist({ item: named(11, "movie", "Iron Man"), watchState: state(11, 60_000) }),
        inCollection({ item: named(12, "movie", "Dune"), watchState: state(12, 60_000, uid(9)) }),
        inPlaylist({ video: video(21, "Talk", 30_000) }),
      ),
    ]);
    await screen.findByRole("heading", { level: 1, name: "Plain" });
    expect(lines()).toEqual(["1h 39m left"]);
    const also = document.querySelector<HTMLElement>(".also")!;
    expect(
      within(also)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href")),
    ).toEqual([
      `/play/${uid(11)}?playlist=${uid(50)}&n=3`,
      `/play/${uid(12)}?collection=${uid(60)}&edition=${uid(9)}`,
      `/play/${uid(21)}?playlist=${uid(50)}&n=3`,
    ]);
    expect(also.textContent).not.toContain("MCU Chronological");
  });

  it("shows at most three Also in progress rows", async () => {
    home([
      watching(
        ...[10, 11, 12, 13, 14].map((n) => ({
          item: named(n, "movie", `M${n}`),
          watchState: state(n, 60_000),
        })),
      ),
    ]);
    await screen.findByRole("heading", { level: 1, name: "M10" });
    expect(within(document.querySelector<HTMLElement>(".also")!).getAllByRole("link")).toHaveLength(
      3,
    );
  });

  it("leaves an entry without a container as it was", async () => {
    home([watching({ item: named(10, "movie", "Plain"), watchState: state(10, 60_000, uid(9)) })]);
    await screen.findByRole("heading", { level: 1, name: "Plain" });
    expect(lines()).toEqual(["1h 39m left"]);
    expect(hero("Resume").getAttribute("href")).toBe(`/play/${uid(10)}?edition=${uid(9)}`);
  });

  it("names an episode's show over its code, title and time left, with how far along it is", async () => {
    home([
      watching({
        item: named(30, "episode", "Pilot", { seasonNumber: 1, episodeNumber: 2 }),
        show: named(31, "show", "Severance"),
        watchState: state(30, 6_000_000 / 2),
      }),
    ]);
    await screen.findByRole("heading", { level: 1, name: "Severance" });
    expect(lines()).toEqual(["S1 E2 · Pilot · 50m left"]);
    expect(
      within(document.querySelector<HTMLElement>(".hero-tile")!).getByRole("img", {
        name: "50 percent watched",
      }),
    ).toBeTruthy();
  });
});

describe("Next up in a container", () => {
  const wide = () => [...document.querySelectorAll<HTMLElement>(".strip a.wide")];

  it("shows the container's place in place of the show name and plays inside the container", async () => {
    home([
      nextUp(
        inPlaylist({ item: named(10, "movie", "Iron Man") }),
        inCollection({ item: named(11, "movie", "Dune: Part Two") }),
        { item: named(30, "episode", "Pilot"), show: named(31, "show", "Next Show") },
      ),
    ]);
    await screen.findByRole("region", { name: "Next up" });
    const [pl, co, ep] = wide();
    expect(pl.querySelector("b")!.textContent).toBe("Iron Man");
    expect(pl.querySelector(":scope > .sub")!.textContent).toBe("4 of 27 in MCU Chronological");
    expect(pl.getAttribute("href")).toBe(`/play/${uid(10)}?playlist=${uid(50)}&n=3`);
    expect(pl.getAttribute("aria-label")).toBe("Play Iron Man, 4 of 27 in MCU Chronological");
    expect(pl.querySelector(".playmark")).toBeTruthy();
    expect(pl.querySelector(".dot")).toBeTruthy();
    expect(co.querySelector(":scope > .sub")!.textContent).toBe("2 of 3 in Dune Saga");
    expect(co.getAttribute("href")).toBe(`/play/${uid(11)}?collection=${uid(60)}`);
    expect(ep.querySelector(".sub")!.textContent).toContain("Next Show");
    expect(ep.getAttribute("href")).toBe(`/play/${uid(30)}`);
  });

  it("draws a YouTube video's tile with its thumbnail art", async () => {
    home([nextUp(inPlaylist({ video: video(20, "Talk") }))]);
    await screen.findByRole("region", { name: "Next up" });
    const t = wide()[0];
    expect(t.querySelector("b")!.textContent).toBe("Talk");
    expect(t.querySelector(":scope > .sub")!.textContent).toBe("4 of 27 in MCU Chronological");
    expect(t.querySelector(".art")!.getAttribute("data-ph")).toBe("video");
    expect(t.getAttribute("href")).toBe(`/play/${uid(20)}?playlist=${uid(50)}&n=3`);
    expect(t.getAttribute("aria-label")).toBe("Play Talk, 4 of 27 in MCU Chronological");
  });
});

describe("Home tiles", () => {
  const progress = (id: number, episodes: number, unwatched: number, inProgress = false) => ({
    showId: uid(id),
    seasons: 1,
    episodes,
    unwatched,
    inProgress,
  });
  const timed = { parsedYear: 2026, metadata: { runtimeMinutes: 114 } };
  const rows = [
    {
      kind: "occasion",
      occasion: { id: uid(7), name: "Silent Night In", anchorDate: "2026-12-25" },
      entries: [
        { item: { ...item(10, "movie", { parsedTitle: "Unwatched Movie" }), ...timed } },
        {
          item: item(11, "movie", { parsedTitle: "Partial Movie" }),
          watchState: state(11, 5000),
        },
        {
          item: item(12, "movie", { parsedTitle: "Watched Movie" }),
          watchState: state(12, 0, undefined, true),
        },
      ],
    },
    {
      kind: "recently_added",
      entries: [
        { item: item(20, "show", { parsedTitle: "Fresh Show" }), showProgress: progress(20, 4, 4) },
        {
          item: item(21, "show", { parsedTitle: "Started Show" }),
          showProgress: progress(21, 4, 3),
        },
        {
          item: item(22, "show", { parsedTitle: "Playing Show" }),
          showProgress: progress(22, 4, 4, true),
        },
        { item: item(23, "show", { parsedTitle: "Done Show" }), showProgress: progress(23, 4, 0) },
      ],
    },
    {
      kind: "next_up",
      entries: [
        {
          item: item(30, "episode", { parsedTitle: "Pilot" }),
          show: item(31, "show", { parsedTitle: "Next Show" }),
        },
        {
          item: item(32, "episode", { parsedTitle: "Second" }),
          show: item(33, "show", { parsedTitle: "Resumed Show" }),
          watchState: state(32, 9000),
        },
      ],
    },
  ];
  const dots = (el: Element) => {
    const d = el.querySelector(".dot");
    return d ? (d.classList.contains("half") ? "half" : "full") : "none";
  };
  const tile = (name: string) =>
    [...document.querySelectorAll(".poster, .wide")].find((t) => t.textContent!.includes(name))!;

  it("marks a movie by its watch state, a show by its progress and a Next up episode by its own", async () => {
    home(rows);
    await screen.findByRole("region", { name: "Recently added" });
    expect(dots(tile("Unwatched Movie"))).toBe("full");
    expect(dots(tile("Partial Movie"))).toBe("half");
    expect(dots(tile("Watched Movie"))).toBe("none");
    expect(dots(tile("Fresh Show"))).toBe("full");
    expect(dots(tile("Started Show"))).toBe("half");
    expect(dots(tile("Playing Show"))).toBe("half");
    expect(dots(tile("Done Show"))).toBe("none");
    expect(dots(tile("Next Show"))).toBe("full");
    expect(dots(tile("Resumed Show"))).toBe("half");
  });

  it("carries no Movie or TV label, and names a Next up episode by its own name with its show beneath", async () => {
    home(rows);
    await screen.findByRole("region", { name: "Recently added" });
    expect(document.querySelector(".poster .tag")).toBeNull();
    const t = tile("Next Show");
    expect(t.querySelector("b")!.textContent).toBe("Pilot");
    expect(t.querySelector(".sub")!.textContent).toBe("Next Show");
  });

  it("reads a movie's runtime and year the way the Movies grid does", async () => {
    home(rows);
    await screen.findByRole("region", { name: "Recently added" });
    expect(tile("Unwatched Movie").querySelector(".sub")!.textContent).toBe("1h 54m · 2026");
  });

  it("heads the rows in the server's order, an occasion by its headline with See all", async () => {
    home([
      { ...rows[0], occasion: { ...(rows[0].occasion as object), headline: "Cozy Christmas" } },
      rows[1],
      rows[2],
    ]);
    await screen.findByRole("region", { name: "Recently added" });
    expect([...document.querySelectorAll("main h2, .page h2")].map((h) => h.textContent)).toEqual([
      "Cozy Christmas",
      "Recently added",
      "Next up",
    ]);
    expect(screen.getByRole("link", { name: "See all" }).getAttribute("href")).toBe(
      `/occasion/${uid(7)}`,
    );
  });

  it("draws On now's station and New from your channels' video", async () => {
    home([
      {
        kind: "on_now",
        entries: [
          {
            station: {
              id: uid(80),
              name: "Late Night",
              kind: "movies",
              onAir: { status: "off_schedule" },
            },
          },
        ],
      },
      { kind: "new_videos", entries: [{ video: video(40, "Fresh Upload") }] },
    ]);
    const tune = await screen.findByRole("link", { name: "Watch Movies: Late Night" });
    expect(tune.getAttribute("href")).toBe(`/tune/${uid(80)}`);
    expect(screen.getByRole("region", { name: "New from your channels" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Fresh Upload/ }).getAttribute("href")).toBe(
      `/video/${uid(40)}`,
    );
  });
});

describe("an empty Home", () => {
  it("says there is nothing yet, and to an admin where to add a library", async () => {
    home([]);
    expect(
      await screen.findByText("Nothing here yet. Add a library in the admin console"),
    ).toBeTruthy();
    document.body.replaceChildren();
    renderApp(
      "/",
      shell({
        "GET /me": { ...me(1), account: acct(1, "Helga", "adult") },
        [`GET /profiles/${uid(1)}/home`]: { rows: [] },
      }),
    );
    expect(await screen.findByText("Nothing here yet.")).toBeTruthy();
  });

  it("asks Home for today's rows as the profile", async () => {
    home([]);
    await screen.findByText(/Nothing here yet/);
    const ask = calls.find((c) => c.key === `GET /profiles/${uid(1)}/home`)!;
    expect(ask.query).toMatch(/date=\d{4}-\d\d-\d\d/);
    expect(ask.query).not.toContain("rows=");
  });
});

describe("live refresh", () => {
  const first = [
    watching({ item: named(10, "movie", "Old Movie"), watchState: state(10, 60_000) }),
    { kind: "recently_added", entries: [{ item: named(20, "movie", "Added Movie") }] },
  ];

  /** A server whose event stream says events once, when let go, and then holds its polls. */
  const stream = (events: unknown[], now: () => { kind: string }[]) => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let polls = 0;
    const routes = {
      "GET /events": () =>
        polls++ === 0
          ? gate.then(() => ({ cursor: "c", resync: false, events }))
          : new Promise(() => {}),
      [`GET /profiles/${uid(1)}/home`]: (_: unknown, u: URL) => ({
        rows: u.searchParams.has("rows")
          ? now().filter((r) => u.searchParams.getAll("rows").includes(r.kind))
          : now(),
      }),
    };
    return { routes, release };
  };

  it("reads only the watching rows when only watching changed, and keeps the rest in place", async () => {
    let now = first;
    const { routes, release } = stream([{ kind: "playback", change: "moved" }], () => now);
    renderApp("/", shell(routes));
    await screen.findByRole("heading", { level: 1, name: "Old Movie" });
    calls.length = 0;
    now = [
      watching({ item: named(11, "movie", "New Movie"), watchState: state(11, 60_000) }),
      first[1],
    ];
    release();
    await screen.findByRole("heading", { level: 1, name: "New Movie" });
    const reads = calls.filter((c) => c.key === `GET /profiles/${uid(1)}/home`);
    expect(reads.map((c) => new URLSearchParams(c.query).getAll("rows"))).toEqual([
      ["continue_watching", "next_up", "on_now"],
    ]);
    expect(screen.getByRole("link", { name: /Added Movie/ })).toBeTruthy();
  });

  it("reads nothing at once when the change is to a title no watching row shows", async () => {
    const { routes, release } = stream([{ kind: "watch_state", itemId: uid(99) }], () => first);
    renderApp("/", shell(routes));
    await screen.findByRole("heading", { level: 1, name: "Old Movie" });
    calls.length = 0;
    release();
    await new Promise((r) => setTimeout(r, 600));
    expect(calls.filter((c) => c.key === `GET /profiles/${uid(1)}/home`)).toEqual([]);
  });

  it("reads all of Home once a minute has passed, so a title started elsewhere appears", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      let now = first;
      const { routes, release } = stream([{ kind: "watch_state", itemId: uid(99) }], () => now);
      renderApp("/", shell(routes));
      await screen.findByRole("heading", { level: 1, name: "Old Movie" });
      calls.length = 0;
      now = [
        watching({ item: named(99, "movie", "Started Elsewhere"), watchState: state(99, 60_000) }),
        first[1],
      ];
      vi.setSystemTime(Date.now() + AGGREGATE_MS);
      release();
      await screen.findByRole("heading", { level: 1, name: "Started Elsewhere" });
      expect(
        calls
          .filter((c) => c.key === `GET /profiles/${uid(1)}/home`)
          .map((c) => new URLSearchParams(c.query).has("rows")),
      ).toEqual([false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads the watching rows when the change is to a title one shows", async () => {
    let now = first;
    const { routes, release } = stream([{ kind: "watch_state", itemId: uid(10) }], () => now);
    renderApp("/", shell(routes));
    await screen.findByRole("heading", { level: 1, name: "Old Movie" });
    calls.length = 0;
    now = [
      watching({ item: named(10, "movie", "Old Movie"), watchState: state(10, 90_000) }),
      first[1],
    ];
    release();
    await waitFor(() =>
      expect(
        calls
          .filter((c) => c.key === `GET /profiles/${uid(1)}/home`)
          .map((c) => new URLSearchParams(c.query).getAll("rows")),
      ).toEqual([["continue_watching", "next_up", "on_now"]]),
    );
  });

  it("reads all of Home when a watching row appears that was not there", async () => {
    let now = first;
    const { routes, release } = stream([{ kind: "watch_state" }], () => now);
    renderApp("/", shell(routes));
    await screen.findByRole("heading", { level: 1, name: "Old Movie" });
    calls.length = 0;
    now = [
      ...first,
      {
        kind: "next_up",
        entries: [{ item: named(30, "episode", "Pilot"), show: named(31, "show", "Next Show") }],
      },
    ];
    release();
    await screen.findByRole("region", { name: "Next up" });
    const reads = calls.filter((c) => c.key === `GET /profiles/${uid(1)}/home`);
    expect(reads.map((c) => new URLSearchParams(c.query).has("rows"))).toEqual([true, false]);
  });

  it("reads Home again, whole, when the library changed", async () => {
    let now = first;
    const { routes, release } = stream([{ kind: "library" }], () => now);
    renderApp("/", shell(routes));
    await screen.findByRole("heading", { level: 1, name: "Old Movie" });
    calls.length = 0;
    now = [
      first[0],
      { kind: "recently_added", entries: [{ item: named(21, "movie", "Newer Movie") }] },
    ];
    release();
    await screen.findByRole("link", { name: /Newer Movie/ });
    expect(
      calls
        .filter((c) => c.key === `GET /profiles/${uid(1)}/home`)
        .map((c) => new URLSearchParams(c.query).has("rows")),
    ).toEqual([false]);
  });

  const HOME = `GET /profiles/${uid(1)}/home`;
  const reads = () =>
    calls.filter((c) => c.key === HOME).map((c) => new URLSearchParams(c.query).has("rows"));

  it("keeps a full read that lands while the watching rows are read", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      let now = first;
      const { routes, release } = stream(
        [
          { kind: "watch_state", itemId: uid(10) },
          { kind: "watch_state", itemId: uid(99) },
        ],
        () => now,
      );
      let answer = () => {};
      const held = new Promise<void>((r) => (answer = r));
      const read = routes[HOME];
      renderApp(
        "/",
        shell({
          ...routes,
          [HOME]: (b: unknown, u: URL) =>
            u.searchParams.has("rows") ? held.then(() => read(b, u)) : read(b, u),
        }),
      );
      await screen.findByRole("heading", { level: 1, name: "Old Movie" });
      calls.length = 0;
      now = [
        watching({ item: named(10, "movie", "Old Movie"), watchState: state(10, 90_000) }),
        { kind: "recently_added", entries: [{ item: named(21, "movie", "Newer Movie") }] },
      ];
      vi.setSystemTime(Date.now() + AGGREGATE_MS);
      release();
      await screen.findByRole("link", { name: /Newer Movie/ });
      answer();
      await new Promise((r) => setTimeout(r, 100));
      expect(reads()).toEqual([true, false]);
      expect(screen.getByRole("link", { name: /Newer Movie/ })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads all of Home again when watching changes while it is being read whole", async () => {
    let tell: ((b: unknown) => void) | undefined;
    const say = async (events: unknown[]) => {
      await until(() => tell);
      const t = tell!;
      tell = undefined;
      t({ cursor: "c", resync: false, events });
    };
    let now = first;
    let answer = () => {};
    let held = Promise.resolve();
    renderApp(
      "/",
      shell({
        "GET /events": () => new Promise((r) => (tell = r)),
        [HOME]: (_: unknown, u: URL) =>
          u.searchParams.has("rows") ? { rows: now } : held.then(() => ({ rows: now })),
      }),
    );
    await screen.findByRole("heading", { level: 1, name: "Old Movie" });
    calls.length = 0;
    held = new Promise((r) => (answer = r));
    await say([{ kind: "library" }]);
    await until(() => reads().length === 1);
    now = [
      watching({ item: named(11, "movie", "New Movie"), watchState: state(11, 60_000) }),
      first[1],
    ];
    await say([{ kind: "watch_state", itemId: uid(10) }]);
    await new Promise((r) => setTimeout(r, 50));
    answer();
    await screen.findByRole("heading", { level: 1, name: "New Movie" });
    expect(reads()).toEqual([false, false]);
  });
});
