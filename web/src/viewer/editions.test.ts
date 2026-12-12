// Component tests for editions: the real pages and generated client against a
// mocked API.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../shared/api";
import { boot } from "../app";
import { at, calls, json, mockFetch, none, root, until } from "../shared/testSupport";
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
const page = (items: unknown[]) => ({ items });
const base = (watch: unknown[] = []) => ({
  "GET /health": { status: "ok", version: "1.0.0", setupRequired: false },
  "GET /me": {
    device: { id: uid(1) },
    account: acct(1, "Helga"),
    activeProfileId: uid(1),
    household: { id: uid(1), name: "Helga", adultId: uid(1), createdAt: ts },
    profiles: [acct(1, "Helga"), acct(5, "Bea")],
  },
  [`GET /profiles/${uid(1)}/watch-state`]: page(watch),
  [`GET /profiles/${uid(1)}/show-progress`]: page([]),
  ...Object.fromEntries(
    watch.map((w) => [
      `GET /profiles/${uid(1)}/watch-state/${(w as { itemId: string }).itemId}`,
      w,
    ]),
  ),
  "GET /watch-together": page([]),
  "GET /media-files": page([]),
});
const copy = (mediaFileId: number, quality: string) => ({ mediaFileId: uid(mediaFileId), quality });
const STANDARD = {
  id: uid(401),
  name: "Standard",
  isDefault: true,
  runtimeMs: 7_800_000,
  copies: [copy(1, "4K"), copy(2, "1080p")],
};
const EXTENDED = {
  id: uid(402),
  name: "Extended",
  isDefault: false,
  runtimeMs: 13_680_000,
  copies: [copy(3, "1080p")],
};
const movie = (editions: unknown[]) => ({
  id: uid(30),
  posterUrl: `/api/v2/artwork/w500/${uid(30)}.jpg`,
  backdropUrl: `/api/v2/artwork/w1280/${uid(30)}.jpg`,
  libraryId: uid(1),
  kind: "movie",
  parsedTitle: "Lantern Coast",
  parsedYear: 2004,
  addedAt: ts,
  modifiedAt: ts,
  editions,
});
const position = (editionId?: number) => ({
  itemId: uid(30),
  positionMs: 600_000,
  editionId: editionId === undefined ? undefined : uid(editionId),
  watched: false,
  playCount: 0,
  changedAt: ts,
});
const details = (editions: unknown[], watch: unknown[] = [], extra = {}) => ({
  ...base(watch),
  [`GET /items/${uid(30)}`]: movie(editions),
  [`GET /items/${uid(30)}/credits`]: { cast: [], crew: [] },
  [`GET /profiles/${uid(1)}/playlists`]: page([
    {
      id: uid(5),
      profileId: uid(1),
      access: "owner",
      name: "Weekend",
      kind: "movies",
      itemCount: 0,
      durationMs: 0,
      createdAt: ts,
      modifiedAt: ts,
    },
  ]),
  [`POST /profiles/${uid(1)}/playlists/${uid(5)}/entries`]: {},
  ...extra,
});
const playLink = (r: HTMLElement) => r.querySelector<HTMLAnchorElement>("a.btn.p")!;
// The Edition group in More; the editions here are 401 and 402, in that order.
const edition = (r: HTMLElement) =>
  [...r.querySelectorAll<HTMLElement>("[role=menu][aria-label=More] div[role=presentation]")].find(
    (d) => d.querySelector(".cap")?.textContent === "Edition",
  );
const radios = (g: Element) => [...g.querySelectorAll<HTMLElement>("[role=menuitemradio]")];
const choose = (g: Element, value: number) => radios(g)[value - 401].click();
const checked = (g: Element) =>
  radios(g).findIndex((o) => o.getAttribute("aria-checked") === "true") + 401;

beforeEach(async () => {
  window.onhashchange = null;
  calls.length = 0;
  document.body.replaceChildren();
  location.hash = "";
  await new Promise((r) => setTimeout(r, 0));
  setToken("tok");
});

describe("movie details with editions", () => {
  it("lists each edition with its runtime and qualities, the default first and chosen", async () => {
    await at(`#/movie/${uid(30)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(details([STANDARD, EXTENDED])) });
    await until(() => edition(r));
    const s = edition(r)!;
    expect(text(radios(s))).toEqual(["Standard · 2h 10m · 4K, 1080p", "Extended · 3h 48m · 1080p"]);
    expect(checked(s)).toBe(401);
    expect(playLink(r).textContent).toBe("Play");
    expect(playLink(r).getAttribute("href")).toBe(`#/play/${uid(30)}?edition=${uid(401)}`);
    choose(s, 402);
    expect(playLink(r).getAttribute("href")).toBe(`#/play/${uid(30)}?edition=${uid(402)}`);
  });

  it("lists the audio and subtitles of the selected edition's file, and sends only its track ids", async () => {
    const file = (id: number, size: number, audio: string, subtitle: string) => ({
      id: uid(id),
      itemId: uid(30),
      path: `/movies/Lantern Coast/${audio}.mkv`,
      sizeBytes: size,
      fileModifiedAt: ts,
      tracks: [
        { id: `${id}-v`, index: 0, kind: "video", codec: "h264", width: 1920, height: 1080 },
        { id: `${id}-a`, index: 1, kind: "audio", codec: "aac", language: audio, isDefault: true },
        { id: `${id}-s`, index: 2, kind: "subtitle", codec: "subrip", language: subtitle },
      ],
      chapters: [],
    });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
    Object.defineProperty(navigator, "mediaCapabilities", {
      configurable: true,
      value: { decodingInfo: async () => ({ supported: false }) },
    });
    await at(`#/movie/${uid(30)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch(
        details([STANDARD, EXTENDED], [], {
          // The largest file, listed first, is the Standard's; the Extended plays file 3.
          "GET /media-files": page([
            file(1, 9e9, "English", "fre"),
            file(2, 5e9, "English", "fre"),
            file(3, 5e8, "German", "dut"),
          ]),
          [`POST /items/${uid(30)}/playability`]: { verdict: "direct_play" },
        }),
      ),
    });
    await until(() => edition(r));
    const subs = () => r.querySelector("dl.kv")!.textContent;
    expect(r.querySelector("select[aria-label=Audio]")).toBeNull();
    expect(subs()).toContain("English - AAC");
    choose(edition(r)!, 402);
    await until(() => subs()!.includes("German - AAC"));
    expect(subs()).toContain("Dutch");
    expect(subs()).not.toContain("French");
    expect(subs()).toContain("German.mkv - 500 MB");
    expect(playLink(r).getAttribute("href")).toBe(`#/play/${uid(30)}?edition=${uid(402)}`);
    choose(edition(r)!, 401);
    await until(() => subs()!.includes("English - AAC"));
    expect(playLink(r).getAttribute("href")).toBe(`#/play/${uid(30)}?edition=${uid(401)}`);
  });

  it("shows the format line of the selected edition's file", async () => {
    const file = (id: number, height: number, hdrFormat?: string) => ({
      id: uid(id),
      itemId: uid(30),
      path: `/movies/Lantern Coast/${id}.mkv`,
      sizeBytes: 1e9,
      fileModifiedAt: ts,
      tracks: [{ id: `${id}-v`, index: 0, kind: "video", codec: "hevc", height, hdrFormat }],
      chapters: [],
    });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
    Object.defineProperty(navigator, "mediaCapabilities", {
      configurable: true,
      value: { decodingInfo: async () => ({ supported: false }) },
    });
    await at(`#/movie/${uid(30)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch(
        details([STANDARD, EXTENDED], [], {
          "GET /media-files": page([file(1, 2160, "hdr10"), file(3, 1080)]),
          [`POST /items/${uid(30)}/playability`]: { verdict: "direct_play" },
        }),
      ),
    });
    await until(() => edition(r));
    const line = () => r.querySelector(".fmt")!.textContent;
    expect(r.querySelector(".tag")).toBeNull();
    expect(line()).toBe("4KHDR10");
    choose(edition(r)!, 402);
    await until(() => line() === "1080p");
    choose(edition(r)!, 401);
    await until(() => line() === "4KHDR10");
  });

  it("chooses the edition the saved position belongs to and offers Resume only for it", async () => {
    await at(`#/movie/${uid(30)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(details([STANDARD, EXTENDED], [position(402)])) });
    await until(() => edition(r));
    const s = edition(r)!;
    expect(checked(s)).toBe(402);
    expect(calls.map((c) => c.key)).not.toContain(`GET /profiles/${uid(1)}/watch-state`);
    expect(playLink(r).textContent).toBe("Resume");
    choose(s, 401);
    expect(playLink(r).textContent).toBe("Play");
    choose(s, 402);
    expect(playLink(r).textContent).toBe("Resume");
  });

  it("offers Start over first in More for a title in progress, keeping the chosen edition", async () => {
    await at(`#/movie/${uid(30)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(details([STANDARD, EXTENDED], [position(402)])) });
    await until(() => edition(r));
    const first = r.querySelector("[role=menu][aria-label=More] [role^=menuitem]")!;
    expect(first.textContent).toBe("Start over");
    expect(first.getAttribute("href")).toBe(`#/play/${uid(30)}?edition=${uid(402)}&pos=0`);
    choose(edition(r)!, 401);
    expect(first.getAttribute("href")).toBe(`#/play/${uid(30)}?edition=${uid(401)}&pos=0`);
  });

  it("offers no Start over for a title not in progress", async () => {
    await at(`#/movie/${uid(30)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(details([STANDARD], [])) });
    await until(() => playLink(r));
    expect(r.textContent).not.toContain("Start over");
  });

  it("shows no choice and sends no edition for a title with one edition", async () => {
    await at(`#/movie/${uid(30)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(details([STANDARD], [position(401)])) });
    await until(() => playLink(r));
    expect(edition(r)).toBeUndefined();
    expect(playLink(r).textContent).toBe("Resume");
    expect(playLink(r).getAttribute("href")).toBe(`#/play/${uid(30)}`);

    button(r, "Add to playlist").click();
    await until(() => document.querySelector("[role=dialog] .choices button"));
    button(document.querySelector("[role=dialog]")!, "Weekend").click();
    await until(() => button(r, "Added to Weekend"));
    expect(
      calls.find((c) => c.key === `POST /profiles/${uid(1)}/playlists/${uid(5)}/entries`)!.body,
    ).toEqual({
      itemId: uid(30),
    });
  });

  it("adds the chosen edition to a playlist without asking", async () => {
    await at(`#/movie/${uid(30)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(details([STANDARD, EXTENDED])) });
    await until(() => edition(r));
    choose(edition(r)!, 402);
    button(r, "Add to playlist").click();
    await until(() => document.querySelector("[role=dialog] .choices button"));
    button(document.querySelector("[role=dialog]")!, "Weekend").click();
    await until(() => button(r, "Added to Weekend"));
    const posts = calls.filter(
      (c) => c.key === `POST /profiles/${uid(1)}/playlists/${uid(5)}/entries`,
    );
    expect(posts.map((c) => c.body)).toEqual([{ itemId: uid(30), editionId: uid(402) }]);
  });

  it("hides the choice inside a Watch together", async () => {
    const host = {
      accountId: uid(1),
      name: "Helga",
      role: "host",
      deviceName: "Web",
      platform: "web",
      present: true,
      joinedAt: ts,
    };
    const waiting = {
      id: uid(3),
      itemId: uid(30),
      status: "waiting",
      members: [host],
      joinBy: ts,
      joinMsLeft: 252_000,
      playing: false,
      positionMs: 0,
      version: 1,
      serverTime: ts,
      openedAt: ts,
      serverTimeMs: Date.now(),
      effectiveAtMs: Date.now(),
      effectivePositionMs: 0,
    };
    await at(`#/movie/${uid(30)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch(
        details([STANDARD, EXTENDED], [position(402)], {
          "GET /watch-together": page([waiting]),
          [`GET /watch-together/${uid(3)}`]: waiting,
        }),
      ),
    });
    await until(() => edition(r));
    expect(edition(r)!.hidden).toBe(true);
    expect(button(r, "Start over").hidden).toBe(true);
    // The default edition plays in a Watch together, from the start when the position is another's.
    expect(playLink(r).textContent).toBe("Play together");
  });
});

describe("resuming from the watch state", () => {
  const ep = (id: number, n: number) => ({
    id: uid(id),
    posterUrl: `/api/v2/artwork/w500/${uid(id)}.jpg`,
    backdropUrl: `/api/v2/artwork/w1280/${uid(id)}.jpg`,
    libraryId: uid(2),
    kind: "episode",
    parentId: uid(11),
    seasonNumber: 1,
    episodeNumber: n,
    parsedTitle: `Episode ${n}`,
    addedAt: ts,
    modifiedAt: ts,
  });
  const show = { ...ep(10, 0), kind: "show", parentId: undefined, parsedTitle: "Harbor Lights" };
  const season = { ...ep(11, 0), kind: "season", parentId: uid(10) };
  const library = {
    "GET /items": (_: unknown, u: URL) => {
      const k = u.searchParams.get("kind");
      return page(
        k === "movie"
          ? [movie([]), { ...movie([]), id: uid(31), parsedTitle: "Tidewater" }]
          : k === "show"
            ? [show]
            : k === "season"
              ? [season]
              : k === "episode"
                ? [ep(21, 1), ep(22, 2)]
                : [],
      );
    },
    [`GET /items/${uid(10)}`]: show,
    [`GET /items/${uid(11)}`]: season,
    [`GET /items/${uid(21)}`]: ep(21, 1),
    [`GET /items/${uid(30)}`]: movie([]),
    [`GET /items/${uid(31)}`]: { ...movie([]), id: uid(31), parsedTitle: "Tidewater" },
  };
  const at2 = (itemId: number, editionId: number | undefined, lastPlayedAt: string) => ({
    ...position(editionId),
    itemId: uid(itemId),
    lastPlayedAt,
  });
  const watch = [
    at2(30, 402, "2026-01-03T00:00:00Z"),
    at2(31, undefined, "2026-01-02T00:00:00Z"),
    at2(21, 501, "2026-01-01T00:00:00Z"),
  ];
  /** Home continuing watch, each state with its title and an episode's show. */
  const home = (states: ReturnType<typeof at2>[]) => ({
    [`GET /v3/profiles/${uid(1)}/home`]: {
      rows: [
        {
          kind: "continue_watching",
          entries: states.map((w) => ({
            item: library[`GET /items/${w.itemId}` as keyof typeof library],
            watchState: w,
            ...(w.itemId === uid(21) ? { show } : {}),
          })),
        },
      ],
    },
  });

  it("sends the edition the position belongs to from Home and the show and season pages", async () => {
    await at("#/");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(watch),
        ...library,
        ...home(watch),
        [`GET /items/${uid(10)}/credits`]: { cast: [], crew: [] },
      }),
    });
    await until(() => r.querySelector(".hero"));
    expect(r.querySelector(".hero-tile")!.getAttribute("data-art")).toBe(
      `/api/v2/artwork/w1280/${uid(30)}.jpg`,
    );
    expect(button(r, "Resume").getAttribute("href")).toBe(`#/play/${uid(30)}?edition=${uid(402)}`);
    expect(button(r, "Details").getAttribute("href")).toBe(`#/movie/${uid(30)}`);
    const also = [...r.querySelectorAll(".also a")].map((a) => a.getAttribute("href"));
    expect(also).toEqual([`#/play/${uid(31)}`, `#/play/${uid(21)}?edition=${uid(501)}`]);

    for (const [hash, label] of [
      [`#/show/${uid(10)}`, "Resume S1 E1"],
      [`#/season/${uid(11)}`, "Resume S1 E1"],
      [`#/episode/${uid(21)}`, "Resume"],
    ]) {
      await at(hash);
      await until(() => button(r, label));
      expect(button(r, label).getAttribute("href")).toBe(`#/play/${uid(21)}?edition=${uid(501)}`);
    }
  });

  it("shows an episode's show backdrop in the Home hero", async () => {
    await at("#/");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base([at2(21, 501, ts)]),
        ...library,
        ...home([at2(21, 501, ts)]),
      }),
    });
    await until(() => r.querySelector(".hero"));
    expect(r.querySelector(".hero-tile")!.getAttribute("data-art")).toBe(
      `/api/v2/artwork/w1280/${uid(10)}.jpg`,
    );
  });
});

describe("add to playlist where editions are not known", () => {
  it("asks which edition after a 400 on editionId and adds again with it", async () => {
    const ep = {
      id: uid(21),
      libraryId: uid(2),
      kind: "episode",
      parentId: uid(11),
      seasonNumber: 1,
      episodeNumber: 1,
      parsedTitle: "Pilot",
      addedAt: ts,
      modifiedAt: ts,
    };
    await at(`#/episode/${uid(21)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...details([]),
        "GET /items": (_: unknown, u: URL) => {
          const k = u.searchParams.get("kind");
          return page(
            k === "show"
              ? [{ ...ep, id: uid(10), kind: "show", parsedTitle: "Harbor Lights" }]
              : k === "season"
                ? [{ ...ep, id: uid(11), kind: "season", parentId: uid(10) }]
                : k === "episode"
                  ? [ep]
                  : [],
          );
        },
        [`GET /items/${uid(21)}`]: { ...ep, editions: [STANDARD, EXTENDED] },
        [`GET /items/${uid(11)}`]: { ...ep, id: uid(11), kind: "season", parentId: uid(10) },
        [`GET /items/${uid(10)}`]: {
          ...ep,
          id: uid(10),
          kind: "show",
          parsedTitle: "Harbor Lights",
        },
        [`GET /profiles/${uid(1)}/playlists`]: page([
          {
            id: uid(6),
            profileId: uid(1),
            access: "owner",
            name: "Binge",
            kind: "tv",
            itemCount: 0,
            durationMs: 0,
            createdAt: ts,
            modifiedAt: ts,
          },
        ]),
        [`POST /profiles/${uid(1)}/playlists/${uid(6)}/entries`]: (b: unknown) =>
          (b as { editionId?: number }).editionId
            ? {}
            : json(
                {
                  code: "bad_request",
                  message: "invalid",
                  fields: [{ field: "editionId", message: "choose an edition" }],
                },
                400,
              ),
      }),
    });
    await until(() => button(r, "Add to playlist"));
    button(r, "Add to playlist").click();
    await until(() => document.querySelector("[role=dialog] .choices button"));
    button(document.querySelector("[role=dialog]")!, "Binge").click();
    await until(() => button(document.body, "Extended · 3h 48m · 1080p"));
    button(document.body, "Extended · 3h 48m · 1080p").click();
    await until(() => button(r, "Added to Binge"));
    const posts = calls.filter(
      (c) => c.key === `POST /profiles/${uid(1)}/playlists/${uid(6)}/entries`,
    );
    expect(posts.map((c) => c.body)).toEqual([
      { itemId: uid(21) },
      { itemId: uid(21), editionId: uid(402) },
    ]);
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });
});

describe("playlist rows", () => {
  it("names the edition after the title only when the entry carries one", async () => {
    const entry = (id: number, editionName?: string) => ({
      id: uid(id),
      playlistId: uid(5),
      position: id - 1,
      kind: "movie",
      itemId: uid(30),
      editionId: uid(402),
      editionName,
      itemCount: 1,
      durationMs: 0,
      addedAt: ts,
      item: movie([]),
    });
    await at(`#/playlist/${uid(5)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        [`GET /profiles/${uid(1)}/playlists/${uid(5)}`]: {
          id: uid(5),
          profileId: uid(1),
          access: "owner",
          name: "Weekend",
          kind: "movies",
          itemCount: 2,
          durationMs: 0,
          createdAt: ts,
          modifiedAt: ts,
        },
        [`GET /profiles/${uid(1)}/playlists/${uid(5)}/entries`]: page([
          entry(1, "Extended"),
          entry(2),
        ]),
        [`GET /profiles/${uid(1)}/playlists/${uid(5)}/play-order`]: page([]),
      }),
    });
    await until(() => r.querySelector(".tracks"));
    const titles = text(r.querySelectorAll(".tracks .qrow b")).map((t) => t!.split("2004")[0]);
    expect(titles).toEqual(["Lantern Coast · Extended", "Lantern Coast"]);
  });
});

describe("player", () => {
  const stream = () =>
    json(
      {
        sessionId: uid(7),
        entry: {
          position: 0,
          verdict: "direct_play",
          videoAction: "copy",
          audioAction: "copy",
          subtitleAction: "none",
          bad: false,
        },
        streamUrl: "/api/v2/streams/k/0/file",
        streamKind: "file",
        positionMs: 0,
        negotiated: { verdict: "direct_play", width: 1920, height: 1080, bitrate: 8e6 },
        rungs: [],
        sidecars: [],
      },
      201,
    );
  const routes = (extra = {}) => ({
    ...base(),
    [`GET /items/${uid(30)}`]: movie([STANDARD, EXTENDED]),
    [`GET /items/${uid(31)}`]: { ...movie([]), id: uid(31), parsedTitle: "Tidewater" },
    "POST /playback/sessions": stream,
    [`PUT /playback/sessions/${uid(7)}/position`]: none,
    [`DELETE /playback/sessions/${uid(7)}`]: none,
    ...extra,
  });
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    HTMLMediaElement.prototype.play = async () => {};
    HTMLMediaElement.prototype.pause = () => {};
    Object.defineProperty(navigator, "mediaCapabilities", {
      configurable: true,
      value: { decodingInfo: async () => ({ supported: false }) },
    });
  });
  const started = () => calls.find((c) => c.key === "POST /playback/sessions")!.body;

  it("starts the edition chosen on details", async () => {
    await at(`#/play/${uid(30)}?edition=${uid(402)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(routes()) });
    await until(() => r.querySelector(".player video"));
    expect(started()).toMatchObject({ itemId: uid(30), editionId: uid(402) });
  });

  it("starts a play-order row with its edition and names it, and the next row's", async () => {
    await at(`#/play/${uid(30)}?playlist=${uid(9)}&n=0`);
    const r = root();
    await boot(r, {
      fetch: mockFetch(
        routes({
          [`GET /profiles/${uid(1)}/playlists/${uid(9)}/play-order`]: page([
            {
              entryId: uid(1),
              itemId: uid(30),
              kind: "movie",
              editionId: uid(402),
              editionName: "Extended",
              item: movie([]),
            },
            {
              entryId: uid(2),
              itemId: uid(31),
              kind: "movie",
              editionId: uid(403),
              editionName: "Director's Cut",
              item: { ...movie([]), id: uid(31), parsedTitle: "Tidewater" },
            },
          ]),
          [`GET /profiles/${uid(1)}/up-next/${uid(30)}`]: {
            itemId: uid(31),
            kind: "movie",
            title: "Tidewater · Director's Cut",
            editionId: uid(403),
            index: 1,
          },
        }),
      ),
    });
    await until(() => r.querySelector(".player video"));
    expect(started()).toMatchObject({ itemId: uid(30), editionId: uid(402), playlistId: uid(9) });
    expect(r.querySelector(".ph b.t")!.textContent).toBe("Lantern Coast · Extended");
    expect(calls.find((c) => c.key === `GET /profiles/${uid(1)}/up-next/${uid(30)}`)!.query).toBe(
      `?playlistId=${uid(9)}&index=0`,
    );
    r.querySelector("video")!.dispatchEvent(new Event("ended"));
    expect(r.querySelector(".upnext")!.textContent).toContain(
      "Up next: Tidewater · Director's Cut in 10s",
    );
  });

  it("sends no edition in a Watch together", async () => {
    await at(`#/play/${uid(30)}?edition=${uid(402)}`);
    const r = root();
    const joined = {
      id: uid(3),
      itemId: uid(30),
      status: "joined",
      members: [
        { accountId: uid(5), name: "Bea", role: "host", present: true, joinedAt: ts },
        { accountId: uid(1), name: "Helga", role: "guest", present: true, joinedAt: ts },
      ],
      joinBy: ts,
      joinMsLeft: 0,
      playing: false,
      positionMs: 0,
      version: 1,
      serverTime: ts,
      openedAt: ts,
      serverTimeMs: Date.now(),
      effectiveAtMs: Date.now(),
      effectivePositionMs: 0,
    };
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /watch-together": page([joined]),
          [`GET /watch-together/${uid(3)}`]: joined,
        }),
      ),
    });
    await until(() => r.querySelector(".player video"));
    expect(started()).not.toHaveProperty("editionId");
  });

  it("says so when the edition has nothing to play", async () => {
    await at(`#/play/${uid(30)}?edition=${uid(402)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch(
        routes({
          "POST /playback/sessions": () =>
            json({ code: "conflict", message: "nothing playable" }, 409),
        }),
      ),
    });
    await until(() => r.querySelector(".player .fail"));
    expect(r.querySelector(".fail .err")!.textContent).toBe("No way to play this on this device.");
  });
});

describe("audio choice in More", () => {
  // The Standard plays file 1, of two audio tracks, English the default; the Extended file 3, of one.
  const file = (id: number, audio: [string, boolean][]) => ({
    id: uid(id),
    itemId: uid(30),
    path: `/media/${id}.mkv`,
    sizeBytes: 1e9,
    fileModifiedAt: ts,
    tracks: audio.map(([language, isDefault], n) => ({
      id: uid(id * 10 + n),
      index: n,
      kind: "audio",
      codec: "aac",
      channelLayout: "5.1",
      language,
      isDefault,
    })),
    chapters: [],
  });
  const files = page([
    file(1, [
      ["French", false],
      ["English", true],
    ]),
    file(3, [["German", true]]),
  ]);
  const group = (r: HTMLElement, cap = "Audio") =>
    [
      ...r.querySelectorAll<HTMLElement>("[role=menu][aria-label=More] div[role=presentation]"),
    ].find((d) => d.querySelector(".cap")?.textContent === cap && !d.hidden);
  const row = (g: Element, label: string) => radios(g).find((o) => o.textContent === label)!;
  const ticked = (g: Element) =>
    radios(g)
      .filter((o) => o.getAttribute("aria-checked") === "true")
      .map((o) => o.textContent);
  const show = async (editions: unknown[], watch: unknown[] = [], extra = {}) => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
    await at(`#/movie/${uid(30)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch(details(editions, watch, { "GET /media-files": files, ...extra })),
    });
    await until(() => playLink(r));
    return r;
  };

  it("offers the chosen file's tracks, the default checked, and sends nothing until picked", async () => {
    const r = await show([STANDARD, EXTENDED], [position(401)]);
    const g = group(r)!;
    expect(text(radios(g))).toEqual(["French - AAC 5.1", "English - AAC 5.1"]);
    expect(ticked(g)).toEqual(["English - AAC 5.1"]);
    expect(playLink(r).getAttribute("href")).toBe(`#/play/${uid(30)}?edition=${uid(401)}`);
    row(g, "French - AAC 5.1").click();
    expect(ticked(g)).toEqual(["French - AAC 5.1"]);
    expect(playLink(r).getAttribute("href")).toBe(
      `#/play/${uid(30)}?edition=${uid(401)}&audio=${uid(10)}`,
    );
    expect(button(r, "Start over").getAttribute("href")).toBe(
      `#/play/${uid(30)}?edition=${uid(401)}&audio=${uid(10)}&pos=0`,
    );
  });

  it("offers no choice for a file of one audio track", async () => {
    const r = await show([EXTENDED]);
    expect(group(r)).toBeUndefined();
    expect(playLink(r).getAttribute("href")).toBe(`#/play/${uid(30)}`);
  });

  it("drops the pick when the edition changes", async () => {
    const r = await show([STANDARD, EXTENDED]);
    row(group(r)!, "French - AAC 5.1").click();
    choose(edition(r)!, 402);
    expect(group(r)).toBeUndefined();
    expect(playLink(r).getAttribute("href")).toBe(`#/play/${uid(30)}?edition=${uid(402)}`);
    choose(edition(r)!, 401);
    expect(ticked(group(r)!)).toEqual(["English - AAC 5.1"]);
    expect(playLink(r).getAttribute("href")).toBe(`#/play/${uid(30)}?edition=${uid(401)}`);
  });

  it("starts playback with the picked track", async () => {
    HTMLMediaElement.prototype.play = async () => {};
    HTMLMediaElement.prototype.pause = () => {};
    Object.defineProperty(navigator, "mediaCapabilities", {
      configurable: true,
      value: { decodingInfo: async () => ({ supported: false }) },
    });
    const r = await show([STANDARD, EXTENDED], [], {
      "POST /playback/sessions": json({ code: "conflict", message: "nothing playable" }, 409),
    });
    row(group(r)!, "French - AAC 5.1").click();
    location.hash = playLink(r).getAttribute("href")!;
    await until(() => calls.find((c) => c.key === "POST /playback/sessions"));
    expect(calls.find((c) => c.key === "POST /playback/sessions")!.body).toMatchObject({
      itemId: uid(30),
      editionId: uid(401),
      audioTrackId: uid(10),
    });
  });

  it("plays the pick on the default edition's file in a Watch together", async () => {
    const host = {
      accountId: uid(1),
      name: "Helga",
      role: "host",
      deviceName: "Web",
      platform: "web",
      present: true,
      joinedAt: ts,
    };
    const waiting = {
      id: uid(3),
      itemId: uid(30),
      status: "waiting",
      members: [host],
      joinBy: ts,
      joinMsLeft: 252_000,
      playing: false,
      positionMs: 0,
      version: 1,
      serverTime: ts,
      openedAt: ts,
      serverTimeMs: Date.now(),
      effectiveAtMs: Date.now(),
      effectivePositionMs: 0,
    };
    const r = await show([STANDARD, EXTENDED], [position(402)], {
      "GET /watch-together": page([waiting]),
      [`GET /watch-together/${uid(3)}`]: () => new Promise(() => {}),
      [`PUT /watch-together/${uid(3)}/state`]: { ...waiting, playing: true, version: 2 },
    });
    await until(() => playLink(r).textContent === "Play together");
    const g = group(r)!;
    expect(ticked(g)).toEqual(["English - AAC 5.1"]);
    row(g, "French - AAC 5.1").click();
    playLink(r).click();
    await until(() => location.hash.startsWith(`#/play/`));
    expect(location.hash).toBe(`#/play/${uid(30)}?audio=${uid(10)}`);
  });

  it("offers an episode's tracks and sends the pick", async () => {
    const ep = {
      id: uid(21),
      libraryId: uid(2),
      kind: "episode",
      parentId: uid(11),
      seasonNumber: 1,
      episodeNumber: 1,
      parsedTitle: "Pilot",
      addedAt: ts,
      modifiedAt: ts,
    };
    await at(`#/episode/${uid(21)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base([{ ...position(), itemId: uid(21) }]),
        "GET /items": (_: unknown, u: URL) =>
          page(u.searchParams.get("kind") === "episode" ? [ep] : []),
        [`GET /items/${uid(21)}`]: ep,
        [`GET /items/${uid(21)}/credits`]: { cast: [], crew: [] },
        [`GET /items/${uid(11)}`]: { ...ep, id: uid(11), kind: "season", parentId: uid(10) },
        [`GET /items/${uid(10)}`]: { ...ep, id: uid(10), kind: "show" },
        "GET /media-files": files,
      }),
    });
    await until(() => group(r));
    expect(playLink(r).getAttribute("href")).toBe(`#/play/${uid(21)}`);
    row(group(r)!, "French - AAC 5.1").click();
    expect(playLink(r).getAttribute("href")).toBe(`#/play/${uid(21)}?audio=${uid(10)}`);
    expect(button(r, "Start over").getAttribute("href")).toBe(
      `#/play/${uid(21)}?pos=0&audio=${uid(10)}`,
    );
  });
});
