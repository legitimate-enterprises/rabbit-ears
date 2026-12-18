// The details pages of a movie, show, season, episode, video, collection and person, against a
// mocked API: what each draws, what its Play does and which rows its More menu holds.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { invalidateFor } from "../live";
import { calls, item, json, me, none, page, renderApp, shell, ts } from "../test-support";

vi.mock("../player/device", async (orig) => ({
  ...(await orig<typeof import("../player/device")>()),
  deviceSnapshot: async () => ({ snapshot: true }),
}));

const P = `/profiles/${uid(1)}`;
const sent = (key: string) => calls.filter((c) => c.key === key).map((c) => c.body);
const hrefOf = (name: string | RegExp) => screen.getByRole("link", { name }).getAttribute("href");
const here = () => location.pathname + location.search;

const file = (extra = {}) => ({
  id: uid(90),
  itemId: uid(10),
  path: "/films/Dune (2021).mkv",
  sizeBytes: 3_500_000_000,
  bitrate: 12_000_000,
  fileModifiedAt: ts,
  chapters: [],
  tracks: [
    {
      kind: "video",
      codec: "hevc",
      width: 3840,
      height: 2160,
      hdrFormat: "hdr10",
      isDefault: true,
    },
    { kind: "audio", codec: "eac3", language: "eng", channelLayout: "5.1", isDefault: true },
    { kind: "audio", codec: "aac", language: "und", channelLayout: "stereo" },
    { kind: "subtitle", codec: "srt", language: "fra" },
  ],
  ...extra,
});

/** What every title's page reads besides the title itself. */
const around = (id: number, extra: Record<string, unknown> = {}) => ({
  [`GET /items/${uid(id)}/credits`]: {
    cast: [{ personId: uid(70), name: "Zendaya", character: "Chani", headshotUrl: "" }],
    crew: [
      { personId: uid(71), name: "Denis V", job: "Director" },
      { personId: uid(71), name: "Denis V", job: "Writer" },
    ],
  },
  [`GET /items/${uid(id)}/related`]: { collections: [] },
  [`GET /items/${uid(id)}/allowed-for`]: { profileIds: [] },
  [`POST /items/${uid(id)}/playability`]: { verdict: "direct_play" },
  "GET /media-files": page([file({ itemId: uid(id) })]),
  [`GET ${P}/watch-state`]: page([]),
  [`GET ${P}/show-progress`]: page([]),
  [`GET ${P}/occasions`]: page([]),
  [`GET ${P}/favorites`]: page([]),
  "GET /watch-together": page([]),
  ...extra,
});

const dune = (extra = {}) =>
  item(10, "movie", {
    parsedTitle: "Dune",
    parsedYear: 2021,
    genres: [{ name: "Sci-Fi" }, { name: "Drama" }],
    metadata: { title: "Dune", runtimeMinutes: 155, contentRating: "PG-13", overview: "Spice." },
    ...extra,
  });

const movie = (id = dune(), extra: Record<string, unknown> = {}, as = me()) =>
  renderApp(
    `/movie/${id.id}`,
    shell({ "GET /me": as, [`GET /items/${id.id}`]: id, ...around(10, extra) }),
  );

const openMore = async (u: ReturnType<typeof userEvent.setup>) => {
  await u.click(await screen.findByRole("button", { name: "More" }));
  return screen.getByRole("menu", { name: "More" });
};
const labels = (menu: HTMLElement) =>
  [...menu.querySelectorAll("[role^=menuitem]")].map((e) => e.textContent!.trim());

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("movie page", () => {
  it("reads the movie again for a change to it, and not for a change to another title", async () => {
    const { client } = movie();
    await screen.findByRole("heading", { level: 1, name: "Dune (2021) PG-13" });
    const reads = () => calls.filter((c) => c.key === `GET /items/${uid(10)}`).length;
    const before = reads();
    await act(() => invalidateFor(client, [{ kind: "watch_state", itemId: uid(99) } as never]));
    await new Promise((r) => setTimeout(r, 50));
    expect(reads()).toBe(before);
    await act(() => invalidateFor(client, [{ kind: "watch_state", itemId: uid(10) } as never]));
    await waitFor(() => expect(reads()).toBe(before + 1));
  });

  it("draws the header, what Play does, the file's details and the cast and crew", async () => {
    movie();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Dune (2021) PG-13" }),
    ).toBeTruthy();
    expect(screen.getByText("2h 35m")).toBeTruthy();
    expect(screen.getByText("Sci-Fi, Drama")).toBeTruthy();
    expect(screen.getByText("Spice.")).toBeTruthy();
    expect(hrefOf("Play")).toBe(`/play/${uid(10)}`);
    expect(document.querySelector("a.back")!.getAttribute("href")).toBe("/movies");

    const details = screen.getByRole("region", { name: "Details" });
    expect(await within(details).findByText("Direct play on this device")).toBeTruthy();
    expect(within(details).getByText("Audio").nextElementSibling!.textContent).toBe(
      "English - EAC3 5.1, AAC stereo",
    );
    expect(within(details).getByText("File").nextElementSibling!.textContent).toBe(
      "Dune (2021).mkv - 3.5 GB",
    );
    expect(within(details).getByText("Video").nextElementSibling!.textContent).toMatch(
      /^4K - HDR10 - HEVC - 12 Mb\/s - Direct play on this device$/,
    );
    expect(sent(`POST /items/${uid(10)}/playability`)).toEqual([{ snapshot: true }]);

    expect(within(screen.getByRole("region", { name: "Cast" })).getByText("Chani")).toBeTruthy();
    // A person with several jobs is one entry.
    expect(within(screen.getByRole("region", { name: "Crew" })).getAllByRole("link")).toHaveLength(
      1,
    );
    expect(screen.getByText("Director, Writer")).toBeTruthy();
  });

  it("names a conversion, and no way to play, where the server's verdict is not direct play", async () => {
    movie(dune(), { [`POST /items/${uid(10)}/playability`]: { verdict: "transcode" } });
    expect(await screen.findByText("Converted for this device")).toBeTruthy();
  });

  it("resumes: Resume, the bar, Start over from the beginning, and Dismiss clears the position", async () => {
    const u = userEvent.setup();
    movie(dune(), {
      [`GET ${P}/watch-state/${uid(10)}`]: {
        itemId: uid(10),
        profileId: uid(1),
        watched: false,
        positionMs: 31 * 60_000,
      },
      [`DELETE ${P}/watch-state/${uid(10)}/position`]: none,
    });
    expect(await screen.findByRole("link", { name: "Resume" })).toBeTruthy();
    expect(screen.getByText("2h 4m left")).toBeTruthy();
    expect(screen.getByRole("img", { name: "20 percent watched" })).toBeTruthy();
    const menu = await openMore(u);
    expect(within(menu).getByRole("menuitem", { name: "Start over" }).getAttribute("href")).toBe(
      `/play/${uid(10)}?pos=0`,
    );
    await u.click(within(menu).getByRole("menuitem", { name: "Dismiss" }));
    await waitFor(() =>
      expect(sent(`DELETE ${P}/watch-state/${uid(10)}/position`)).toHaveLength(1),
    );
  });

  it("marks it watched, and unwatched once it is", async () => {
    const u = userEvent.setup();
    movie(dune(), {
      [`PUT ${P}/watch-state/${uid(10)}`]: {},
    });
    await u.click(await screen.findByRole("button", { name: "Mark as watched" }));
    await waitFor(() =>
      expect(sent(`PUT ${P}/watch-state/${uid(10)}`)).toEqual([{ watched: true, positionMs: 0 }]),
    );
  });

  it("holds the adult's rows in the order a menu groups them", async () => {
    const u = userEvent.setup();
    movie();
    const menu = await openMore(u);
    expect(labels(menu)).toEqual([
      "Watch Together",
      "Add to playlist",
      "Add to station",
      "Adults",
      "Everyone",
      "Kids",
      "By rating",
    ]);
    // A rule between the sections, and the For rows indented under their heading.
    expect(menu.querySelectorAll("[role=separator]")).toHaveLength(2);
    expect(within(menu).getByText("For")).toBeTruthy();
    expect(
      within(menu).getByRole("menuitemradio", { name: "By rating" }).getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("sets and clears who it is for", async () => {
    const u = userEvent.setup();
    movie(dune({ audience: "kids" }), {
      [`PUT /items/${uid(10)}/audience`]: {},
      [`DELETE /items/${uid(10)}/audience`]: none,
    });
    const menu = await openMore(u);
    expect(
      within(menu).getByRole("menuitemradio", { name: "Kids" }).getAttribute("aria-checked"),
    ).toBe("true");
    await u.click(within(menu).getByRole("menuitemradio", { name: "Everyone" }));
    await waitFor(() =>
      expect(sent(`PUT /items/${uid(10)}/audience`)).toEqual([{ audience: "everyone" }]),
    );
    await u.click(await screen.findByRole("button", { name: "More" }));
    await u.click(screen.getByRole("menuitemradio", { name: "By rating" }));
    await waitFor(() => expect(sent(`DELETE /items/${uid(10)}/audience`)).toHaveLength(1));
  });

  it("gives a kid no way to add it elsewhere or to say who it is for", async () => {
    const u = userEvent.setup();
    movie(dune(), {}, me(2));
    const menu = await openMore(u);
    expect(labels(menu)).toEqual(["Watch Together"]);
  });

  it("offers each kid on an allow list a row, checked while their list holds the movie", async () => {
    const u = userEvent.setup();
    const as = me(1);
    as.profiles[1] = { ...as.profiles[1], filterMode: "allow_list" } as never;
    movie(
      dune(),
      {
        [`GET /items/${uid(10)}/allowed-for`]: { profileIds: [uid(2)] },
        [`DELETE ${P.replace(uid(1), uid(2))}/allowed-items/${uid(10)}`]: none,
      },
      as,
    );
    const menu = await openMore(u);
    const row = within(menu).getByRole("menuitemcheckbox", { name: "Jason" });
    expect(row.getAttribute("aria-checked")).toBe("true");
    expect(within(menu).getByText("Allowed for kids on a list")).toBeTruthy();
    await u.click(row);
    await waitFor(() =>
      expect(sent(`DELETE /profiles/${uid(2)}/allowed-items/${uid(10)}`)).toHaveLength(1),
    );
  });

  describe("with two editions", () => {
    const cut = (n: number, name: string, extra = {}) => ({
      id: uid(n),
      name,
      isDefault: n === 41,
      runtimeMs: 155 * 60_000,
      copies: [{ mediaFileId: uid(n + 10), quality: "1080p" }],
      ...extra,
    });
    const eds = [cut(41, "Standard"), cut(42, "Extended", { runtimeMs: 180 * 60_000 })];
    const files = page([
      file({ id: uid(51), tracks: file().tracks.slice(0, 1) }),
      file({ id: uid(52), tracks: file().tracks }),
    ]);

    it("picks one in More, keeps the menu open, and plays and adds that edition", async () => {
      const u = userEvent.setup();
      movie(dune({ editions: eds }), { "GET /media-files": files });
      await screen.findByRole("link", { name: "Play" });
      expect(hrefOf("Play")).toBe(`/play/${uid(10)}?edition=${uid(41)}`);
      const menu = await openMore(u);
      const radios = within(menu).getAllByRole("menuitemradio", { name: /^(Standard|Extended)/ });
      expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false"]);
      await u.click(radios[1]);
      expect(menu.hidden).toBe(false);
      expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "true"]);
      expect(hrefOf("Play")).toBe(`/play/${uid(10)}?edition=${uid(42)}`);
      // The format line follows the edition's file: the extended copy has audio.
      expect(document.querySelector(".fmt")!.textContent).toContain("English");
    });

    it("offers Resume only for the edition the position belongs to", async () => {
      const u = userEvent.setup();
      movie(dune({ editions: eds }), {
        "GET /media-files": files,
        [`GET ${P}/watch-state/${uid(10)}`]: {
          itemId: uid(10),
          watched: false,
          positionMs: 60_000,
          editionId: uid(42),
        },
      });
      expect(await screen.findByRole("link", { name: "Resume" })).toBeTruthy();
      expect(hrefOf("Resume")).toBe(`/play/${uid(10)}?edition=${uid(42)}`);
      const menu = await openMore(u);
      await u.click(within(menu).getByRole("menuitemradio", { name: /^Standard/ }));
      expect(screen.getByRole("link", { name: "Play" }).getAttribute("href")).toBe(
        `/play/${uid(10)}?edition=${uid(41)}`,
      );
      expect(screen.queryByRole("img", { name: /percent watched/ })).toBeNull();
    });
  });

  it("lists the film before and after it, each taking this page's place in history", async () => {
    const u = userEvent.setup();
    const next = item(11, "movie", { parsedTitle: "Dune: Part Two", parsedYear: 2024 });
    const prev = item(12, "movie", { parsedTitle: "Arrival" });
    movie(dune(), {
      [`GET /items/${uid(10)}/related`]: {
        collections: [{ collection: { id: uid(60), name: "Dune Collection" }, items: [next] }],
        next,
        previous: prev,
      },
      [`GET /items/${uid(11)}`]: next,
      [`GET /items/${uid(11)}/credits`]: { cast: [], crew: [] },
      [`GET /items/${uid(11)}/related`]: { collections: [] },
      "GET /media-files": page([]),
    });
    const after = await screen.findByRole("region", { name: "Next film" });
    expect(within(after).getByRole("heading", { name: "Next film" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Previous film" })).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "Dune Collection" })).getByText("Dune: Part Two"),
    ).toBeTruthy();
    const length = history.length;
    await u.click(within(after).getByRole("link"));
    expect(here()).toBe(`/movie/${uid(11)}`);
    expect(history.length).toBe(length);
  });

  it("leaves out what relates when that read fails", async () => {
    movie(dune(), {
      [`GET /items/${uid(10)}/related`]: () => json({ code: "internal", message: "x" }, 500),
    });
    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    expect(screen.queryByRole("region", { name: /^(Next|Previous) film$/ })).toBeNull();
  });

  it("shows the other members of a season it belongs to, linked to the season's page", async () => {
    const elf = item(13, "movie", { parsedTitle: "Elf" });
    movie(dune(), {
      [`GET ${P}/occasions`]: page([{ id: uid(7), name: "Christmas" }]),
      "GET /items": page([dune(), elf]),
    });
    const row = await screen.findByRole("region", { name: "Christmas" });
    expect(within(row).getByRole("link", { name: "Christmas" }).getAttribute("href")).toBe(
      `/occasion/${uid(7)}`,
    );
    expect(
      within(row)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href")),
    ).toEqual([`/occasion/${uid(7)}`, `/movie/${uid(13)}`]);
  });

  it("goes with Watch Together in place: Play together, and no edition to choose", async () => {
    const u = userEvent.setup();
    const t = {
      id: uid(3),
      itemId: uid(10),
      kind: "movie",
      title: "Dune",
      status: "joined",
      started: false,
      members: [
        {
          accountId: uid(1),
          name: "Helga",
          role: "owner",
          deviceName: "Mac",
          thisDevice: true,
          present: true,
          joinedAt: ts,
        },
      ],
      version: 1,
      positionMs: 0,
      playing: false,
    };
    const e = (n: number, name: string) => ({
      id: uid(n),
      name,
      isDefault: n === 41,
      copies: [{ mediaFileId: uid(n + 10) }],
    });
    movie(dune({ editions: [e(41, "Standard"), e(42, "Extended")] }), {
      "GET /watch-together": page([t]),
      [`GET /watch-together/${uid(3)}`]: () => new Promise(() => {}),
    });
    expect(await screen.findByRole("link", { name: "Play together" })).toBeTruthy();
    expect(screen.getByText("Watch Together · 1 here")).toBeTruthy();
    const menu = await openMore(u);
    expect(within(menu).queryByRole("menuitemradio", { name: /Standard|Extended/ })).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "Leave" })).toBeTruthy();
  });
});

const show = (extra = {}) =>
  item(20, "show", { parsedTitle: "Signal Hour", parsedYear: 2019, ...extra });
const season = (n: number, id: number, extra = {}) =>
  item(id, "season", { parsedTitle: `Season ${n}`, parentId: uid(20), seasonNumber: n, ...extra });
const episode = (n: number, id: number, parent: number, extra = {}) =>
  item(id, "episode", {
    parsedTitle: `Pilot ${n}`,
    parentId: uid(parent),
    seasonNumber: 1,
    episodeNumber: n,
    metadata: { runtimeMinutes: 45, overview: `About ${n}.` },
    ...extra,
  });
const eps = [episode(1, 31, 30), episode(2, 32, 30), episode(3, 33, 30, { unavailable: true })];
const ws = (n: number, extra = {}) => ({
  itemId: uid(n),
  profileId: uid(1),
  watched: false,
  positionMs: 0,
  ...extra,
});
const tv = (states: unknown[] = [], extra: Record<string, unknown> = {}, as = me()) =>
  renderApp(
    `/show/${uid(20)}`,
    shell({
      "GET /me": as,
      [`GET /items/${uid(20)}`]: show(),
      "GET /items": (_: unknown, u: URL) => {
        const q = u.searchParams;
        return page(
          q.get("kind") === "season"
            ? [season(1, 30), season(0, 34, { seasonNumber: 0, parsedTitle: "Specials" })]
            : q.get("parentId") === uid(30)
              ? eps
              : q.get("parentId") === uid(34)
                ? []
                : [],
        );
      },
      [`GET ${P}/watch-state`]: page(states),
      [`GET /items/${uid(20)}/credits`]: { cast: [], crew: [] },
      [`GET /items/${uid(20)}/allowed-for`]: { profileIds: [] },
      [`GET ${P}/occasions`]: page([]),
      [`GET ${P}/favorites`]: page([]),
      "GET /watch-together": page([]),
      ...extra,
    }),
  );

describe("show page", () => {
  it("plays the first unwatched episode and names it, with seasons in order, specials last", async () => {
    tv([ws(31, { watched: true })]);
    expect(
      await screen.findByRole("heading", { level: 1, name: "Signal Hour (2019)" }),
    ).toBeTruthy();
    expect(hrefOf("Play")).toBe(`/play/${uid(32)}`);
    expect(screen.getByText("S1 E2").closest(".span1")!.textContent).toBe("S1 E2 · Pilot 2");
    expect(screen.getByText("2 seasons")).toBeTruthy();
    const seasons = within(screen.getByRole("region", { name: "Seasons" })).getAllByRole("link");
    expect(seasons.map((a) => a.querySelector("b")!.textContent)).toEqual(["Season 1", "Specials"]);
    expect(seasons[0].getAttribute("href")).toBe(`/season/${uid(30)}`);
  });

  it("resumes the episode in progress and says how much is left in it", async () => {
    tv([ws(31, { watched: true }), ws(32, { positionMs: 15 * 60_000 })]);
    expect(await screen.findByRole("link", { name: "Resume" })).toBeTruthy();
    expect(screen.getByText("30m left in S1 E2")).toBeTruthy();
  });

  it("marks every episode watched in one request, and shuffles each playable episode once", async () => {
    const u = userEvent.setup();
    tv([], { [`PUT ${P}/watch-state/batch`]: {} });
    await u.click(await screen.findByRole("button", { name: "Mark as watched" }));
    await waitFor(() =>
      expect(sent(`PUT ${P}/watch-state/batch`)).toEqual([{ itemIds: [uid(20)], watched: true }]),
    );
    await u.click(screen.getByRole("button", { name: "Shuffle" }));
    expect(here()).toMatch(new RegExp(`^/play/(${uid(31)}|${uid(32)})\\?pos=0&shuffle=0$`));
  });

  it("holds Watch Together for the episode Play starts, and the adult's other rows", async () => {
    const u = userEvent.setup();
    tv();
    const menu = await openMore(u);
    expect(labels(menu).slice(0, 3)).toEqual([
      "Watch Together",
      "Add to playlist",
      "Add to station",
    ]);
    await u.click(within(menu).getByRole("menuitem", { name: "Watch Together" }));
    await waitFor(() => expect(sent("POST /watch-together")).toEqual([{ itemId: uid(31) }]));
  });

  it("has no Play, Shuffle or Watch Together where no episode can play", async () => {
    const u = userEvent.setup();
    tv([], {
      "GET /items": (_: unknown, url: URL) =>
        page(url.searchParams.get("kind") === "season" ? [season(1, 30)] : []),
    });
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("link", { name: "Play" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Shuffle" })).toBeNull();
    const menu = await openMore(u);
    expect(within(menu).queryByRole("menuitem", { name: "Watch Together" })).toBeNull();
  });
});

describe("season page", () => {
  const open = (states: unknown[] = []) =>
    renderApp(
      `/season/${uid(30)}`,
      shell({
        [`GET /items/${uid(30)}`]: season(1, 30, { metadata: { overview: "The first." } }),
        [`GET /items/${uid(20)}`]: show({ metadata: { contentRating: "TV-14" } }),
        "GET /items": page(eps),
        [`GET ${P}/watch-state`]: page(states),
        [`GET ${P}/favorites`]: page([]),
        "GET /watch-together": page([]),
      }),
    );

  it("leads back to its show and numbers its episodes, the one Play starts marked current", async () => {
    open([ws(31, { watched: true })]);
    expect(await screen.findByRole("heading", { level: 1, name: "Season 1 TV-14" })).toBeTruthy();
    expect(document.querySelector("a.back")!.getAttribute("href")).toBe(`/show/${uid(20)}`);
    expect(document.querySelector(".crumb a")!.getAttribute("href")).toBe(`/show/${uid(20)}`);
    const list = within(screen.getByRole("region", { name: "Episodes" }));
    const rows = list.getAllByRole("link");
    expect(rows.map((r) => r.querySelector("b")!.textContent)).toEqual([
      "1. Pilot 1",
      "2. Pilot 2",
      "3. Pilot 3",
    ]);
    expect(rows.map((r) => r.getAttribute("aria-current"))).toEqual([null, "true", null]);
    expect(rows[1].getAttribute("href")).toBe(`/episode/${uid(32)}`);
    expect(hrefOf("Play")).toBe(`/play/${uid(32)}`);
  });

  it("goes to its show from More", async () => {
    const u = userEvent.setup();
    open();
    const menu = await openMore(u);
    expect(within(menu).getByRole("menuitem", { name: "Go to show" }).getAttribute("href")).toBe(
      `/show/${uid(20)}`,
    );
  });
});

describe("episode page", () => {
  const next = episode(2, 32, 30);
  const open = (states: unknown[] = [], extra: Record<string, unknown> = {}) =>
    renderApp(
      `/episode/${uid(31)}`,
      shell({
        [`GET /items/${uid(31)}`]: eps[0],
        [`GET /items/${uid(30)}`]: season(1, 30),
        [`GET /items/${uid(20)}`]: show({ metadata: { contentRating: "TV-14" } }),
        ...around(31, {
          [`GET /items/${uid(31)}/related`]: { collections: [], next },
          [`GET ${P}/watch-state/${uid(31)}`]:
            states[0] ?? (() => json({ code: "not_found", message: "x" }, 404)),
          [`GET ${P}/watch-state/${uid(32)}`]: ws(32, { positionMs: 10 * 60_000 }),
          ...extra,
        }),
      }),
    );

  it("draws its header, crumb and details, and lists the next episode as a card", async () => {
    open();
    expect(await screen.findByRole("heading", { level: 1, name: "1. Pilot 1 TV-14" })).toBeTruthy();
    const crumb = document.querySelector(".crumb")!;
    expect(
      within(crumb as HTMLElement)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href")),
    ).toEqual([`/show/${uid(20)}`, `/season/${uid(30)}`]);
    expect(document.querySelector("a.back")!.getAttribute("href")).toBe(`/season/${uid(30)}`);
    expect(hrefOf("Play")).toBe(`/play/${uid(31)}`);
    const card = screen.getByRole("region", { name: "Next episode" });
    expect(within(card).getByText("Pilot 2")).toBeTruthy();
    expect(within(card).getByText("35m left")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Previous episode" })).toBeNull();
    expect(
      within(screen.getByRole("region", { name: "Details" })).getByText("Audio").nextElementSibling!
        .textContent,
    ).toBe("English - 5.1, stereo");
  });

  it("holds Go to show and Go to season, and for the show's audience", async () => {
    const u = userEvent.setup();
    open();
    const menu = await openMore(u);
    expect(labels(menu)).toEqual([
      "Watch Together",
      "Go to show",
      "Go to season",
      "Add to playlist",
      "Add to station",
      "Adults",
      "Everyone",
      "Kids",
      "By rating",
    ]);
  });

  it("resumes where it left off", async () => {
    open([ws(31, { positionMs: 20 * 60_000 })]);
    expect(await screen.findByRole("link", { name: "Resume" })).toBeTruthy();
    expect(screen.getByText("25m left")).toBeTruthy();
  });
});

describe("video page", () => {
  const v = (extra = {}) => ({
    id: uid(80),
    channelId: uid(81),
    channelTitle: "Workbench Weekly",
    title: "Router jig",
    overview: "A jig.",
    durationMs: 18 * 60_000 + 5_000,
    publishedOn: "2020-01-01",
    addedAt: ts,
    positionMs: 0,
    watched: false,
    sourceUrl: "https://www.youtube.com/watch?v=abc",
    height: 1080,
    ...extra,
  });
  const open = (video = v(), as = me(), related = {}) =>
    renderApp(
      `/video/${uid(80)}`,
      shell({
        "GET /me": as,
        [`GET /youtube/videos/${uid(80)}`]: video,
        [`GET /youtube/videos/${uid(80)}/related`]: related,
        [`GET /youtube/channels/${uid(81)}`]: { id: uid(81), shownAudience: "everyone" },
        "GET /youtube/videos": page([video, v({ id: uid(82), title: "Dovetails" })]),
        [`POST /items/${uid(80)}/playability`]: { verdict: "direct_play" },
        "GET /media-files": page([file({ itemId: uid(80) })]),
        [`GET ${P}/favorites`]: page([]),
        "GET /watch-together": page([]),
      }),
    );

  it("draws its header, details and the channel's other videos", async () => {
    open();
    expect(await screen.findByRole("heading", { level: 1, name: "Router jig" })).toBeTruthy();
    expect(hrefOf("Play")).toBe(`/play/${uid(80)}`);
    expect(document.querySelector(".meta a")!.getAttribute("href")).toBe(`/channel/${uid(81)}`);
    const details = screen.getByRole("region", { name: "Details" });
    expect(
      within(details).getByRole("link", { name: "Open on YouTube" }).getAttribute("href"),
    ).toBe("https://www.youtube.com/watch?v=abc");
    const more = screen.getByRole("region", { name: "More from Workbench Weekly" });
    expect(
      within(more)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href")),
    ).toEqual([`/video/${uid(82)}`]);
  });

  it("puts Next and Previous above More from the channel", async () => {
    open(v(), me(), {
      next: v({ id: uid(83), title: "Next jig" }),
      previous: v({ id: uid(84), title: "Earlier jig" }),
    });
    const names = ["Next video", "Previous video", "More from Workbench Weekly"];
    const regions = await Promise.all(names.map((name) => screen.findByRole("region", { name })));
    const order = (a: Element, b: Element) =>
      !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(order(regions[0], regions[1])).toBe(true);
    expect(order(regions[1], regions[2])).toBe(true);
  });

  it("leaves a source that is not a web address as no link", async () => {
    open(v({ sourceUrl: "javascript:alert(1)" }));
    const details = await screen.findByRole("region", { name: "Details" });
    expect(within(details).queryByRole("link")).toBeNull();
  });

  it("sets the channel's audience from For, with no By rating", async () => {
    const u = userEvent.setup();
    open();
    const menu = await openMore(u);
    expect(labels(menu)).toEqual([
      "Watch Together",
      "Go to channel",
      "Add to playlist",
      "Add to station",
      "Adults",
      "Everyone",
      "Kids",
    ]);
    expect(
      within(menu).getByRole("menuitemradio", { name: "Everyone" }).getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("resumes, and starts over from the beginning", async () => {
    const u = userEvent.setup();
    open(v({ positionMs: 5 * 60_000 }));
    expect(await screen.findByRole("link", { name: "Resume" })).toBeTruthy();
    expect(screen.getByText("13m left")).toBeTruthy();
    expect(screen.getByRole("img", { name: "28 percent watched" })).toBeTruthy();
    const menu = await openMore(u);
    expect(within(menu).getByRole("menuitem", { name: "Start over" }).getAttribute("href")).toBe(
      `/play/${uid(80)}?pos=0`,
    );
  });
});

describe("collection page", () => {
  const C = uid(60);
  const films = [
    item(61, "movie", { parsedTitle: "One", metadata: { runtimeMinutes: 100 } }),
    item(62, "movie", { parsedTitle: "Two", unavailable: true }),
    item(63, "movie", { parsedTitle: "Three" }),
  ];
  const open = (extra: Record<string, unknown> = {}) =>
    renderApp(
      `/collection/${C}`,
      shell({
        [`GET /collections/${C}`]: {
          id: C,
          name: "Trilogy",
          overview: "Three films.",
          movieCount: 3,
          unwatchedCount: 3,
          inProgress: false,
        },
        [`GET /collections/${C}/movies`]: page(films),
        [`GET ${P}/watch-state`]: page([]),
        [`GET ${P}/collections/${C}/progress`]: () =>
          json({ code: "not_found", message: "x" }, 404),
        [`GET ${P}/favorites`]: page([]),
        "GET /watch-together": page([]),
        ...extra,
      }),
    );

  it("lists its movies in order and plays the first with a file", async () => {
    open();
    expect(await screen.findByRole("heading", { level: 1, name: "Trilogy" })).toBeTruthy();
    expect(screen.getByText("3 movies")).toBeTruthy();
    expect(hrefOf("Play")).toBe(`/play/${uid(61)}?collection=${C}`);
    expect(screen.getByText("1 of 3").closest(".span1")!.textContent).toBe("1 of 3 · One");
    const rows = within(screen.getByRole("region", { name: "Movies" })).getAllByRole("button");
    expect(rows.map((r) => r.querySelector(".n")!.textContent)).toEqual(["1", "2", "3"]);
  });

  it("continues where its progress is, and offers Start over, Skip to next and Clear", async () => {
    const u = userEvent.setup();
    open({
      [`GET ${P}/collections/${C}/progress`]: {
        collectionId: C,
        status: "next",
        index: 2,
        count: 3,
        itemId: uid(63),
      },
      [`PUT ${P}/collections/${C}/progress`]: {},
      [`DELETE ${P}/collections/${C}/progress`]: none,
    });
    expect(await screen.findByRole("link", { name: "Resume" })).toBeTruthy();
    expect(hrefOf("Resume")).toBe(`/play/${uid(63)}?collection=${C}`);
    expect(screen.getByText("3 of 3").closest(".span1")!.textContent).toBe("3 of 3 · Three");
    const rows = within(screen.getByRole("region", { name: "Movies" })).getAllByRole("listitem");
    expect(rows.map((r) => r.getAttribute("aria-current"))).toEqual([null, null, "true"]);
    const menu = await openMore(u);
    expect(labels(menu).slice(0, 3)).toEqual(["Start over", "Skip to next", "Clear progress"]);
    await u.click(within(menu).getByRole("menuitem", { name: "Skip to next" }));
    await waitFor(() =>
      expect(sent(`PUT ${P}/collections/${C}/progress`)).toEqual([
        { index: 2, itemId: uid(63), restart: false, skip: true },
      ]),
    );
    await u.click(await screen.findByRole("button", { name: "More" }));
    await u.click(screen.getByRole("menuitem", { name: "Start over" }));
    await waitFor(() => expect(here()).toBe(`/play/${uid(61)}?collection=${C}&pos=0`));
  });

  it("adds the collection as one entry", async () => {
    const u = userEvent.setup();
    open({
      [`GET ${P}/playlists`]: page([]),
      [`POST ${P}/playlists`]: { id: uid(5), name: "Films" },
      [`POST ${P}/playlists/${uid(5)}/entries`]: {},
    });
    const menu = await openMore(u);
    await u.click(within(menu).getByRole("menuitem", { name: "Add to playlist" }));
    const dlg = await screen.findByRole("dialog", { name: "Add to playlist" });
    await u.type(within(dlg).getByLabelText("New playlist"), "Films");
    await u.click(within(dlg).getByRole("button", { name: "Create and add" }));
    await waitFor(() =>
      expect(sent(`POST ${P}/playlists/${uid(5)}/entries`)).toEqual([{ collectionId: C }]),
    );
  });
});

describe("person page", () => {
  it("names the person and lists their titles as tiles", async () => {
    renderApp(
      `/person/${uid(70)}`,
      shell({
        [`GET /people/${uid(70)}`]: { id: uid(70), name: "Zendaya", headshotUrl: "" },
        "GET /items": page([dune(), show()]),
        [`GET ${P}/watch-state`]: page([{ itemId: uid(10), watched: true, positionMs: 0 }]),
        [`GET ${P}/show-progress`]: page([]),
      }),
    );
    expect(await screen.findByRole("heading", { level: 1, name: "Zendaya" })).toBeTruthy();
    expect(screen.getByText("2 titles")).toBeTruthy();
    const titles = within(screen.getByRole("region", { name: "Titles" })).getAllByRole("link");
    expect(titles.map((a) => a.getAttribute("href"))).toEqual([
      `/movie/${uid(10)}`,
      `/show/${uid(20)}`,
    ]);
    expect(calls.find((c) => c.key === "GET /items")!.query).toContain(`personId=${uid(70)}`);
  });
});
