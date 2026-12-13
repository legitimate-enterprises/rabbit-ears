// Component tests for Music and playlists: the real pages, engine and
// generated client against a mocked API.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../shared/api";
import { boot } from "../app";
import { music, resetMusic } from "./audio";
import {
  at,
  calls,
  choose,
  json,
  menuRows,
  mockFetch,
  none,
  root,
  tags,
  until,
} from "../shared/testSupport";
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
const album = (id: number, title: string, extra = {}) => ({
  id: uid(id),
  libraryId: uid(3),
  artistId: uid(50),
  artistName: "Radiohead",
  title,
  year: 2007,
  songCount: 4,
  durationMs: 1_000_000,
  lossless: true,
  genres: [{ id: uid(1), name: "Rock" }],
  addedAt: ts,
  ...extra,
});
const song = (id: number, title: string) => ({
  id: uid(id),
  libraryId: uid(3),
  albumId: uid(100),
  albumTitle: "In Rainbows",
  albumArtistId: uid(50),
  artistId: uid(50),
  artistName: "Radiohead",
  title,
  trackNumber: id,
  durationMs: 240_000,
  codec: "flac",
  lossless: true,
});
const SONGS = [song(1, "15 Step"), song(2, "Bodysnatchers"), song(3, "Nude"), song(4, "Reckoner")];
let session = 0;
const stream = () => ({
  sessionId: uid(++session),
  entry: {
    position: 0,
    verdict: "direct_play",
    videoAction: "copy",
    audioAction: "copy",
    subtitleAction: "none",
    bad: false,
  },
  streamUrl: `/api/v2/streams/k${session}/0/file`,
  streamKind: "file",
  positionMs: 0,
  negotiated: {
    verdict: "direct_play",
    width: 0,
    height: 0,
    bitrate: 900000,
    audioCodec: "flac",
    lossless: true,
  },
  audio: {
    source: {
      codec: "flac",
      lossless: true,
      bitrate: 900000,
      sampleRateHz: 44100,
      channels: 2,
      sizeBytes: 27_000_000,
    },
    delivered: { verdict: "direct_play", codec: "flac", lossless: true },
  },
  rungs: [],
  sidecars: [],
});
const base = (active = 1) => ({
  "GET /health": { status: "ok", version: "1.0.0", setupRequired: false },
  "GET /me": me(active),
  [`GET /profiles/${uid(1)}/watch-state`]: page([]),
  [`GET /profiles/${uid(1)}/show-progress`]: page([]),
  [`GET /profiles/${uid(2)}/show-progress`]: page([]),
  "GET /genres": page([]),
  "GET /items": page([]),
  "GET /music/albums": (_: unknown, u: URL) =>
    page(
      u.searchParams.get("artistId")
        ? [album(100, "In Rainbows"), album(101, "Kid A", { year: 2000 })]
        : [
            album(100, "In Rainbows"),
            album(102, "Blue Train", {
              artistName: "John Coltrane",
              year: 1958,
              lossless: false,
              genres: [{ id: uid(2), name: "Jazz" }],
              addedAt: "2026-02-01T00:00:00Z",
            }),
          ],
    ),
  [`GET /music/albums/${uid(100)}`]: album(100, "In Rainbows"),
  "GET /music/songs": page(SONGS),
  [`GET /profiles/${uid(1)}/music/recently-played`]: page([]),
  [`GET /profiles/${uid(2)}/music/recently-played`]: page([]),
  "GET /music/artists": page([
    {
      id: uid(50),
      libraryId: uid(3),
      name: "Radiohead",
      sortName: "Radiohead",
      albumCount: 9,
      songCount: 112,
      genres: [],
      addedAt: ts,
    },
  ]),
  "POST /playback/sessions": () => stream(),
  [`PUT /playback/sessions/${uid(1)}/position`]: none,
  [`DELETE /playback/sessions/${uid(1)}`]: none,
  [`DELETE /playback/sessions/${uid(2)}`]: none,
});

beforeEach(async () => {
  window.onhashchange = null;
  // The last test's engine ends its session before this test counts calls.
  resetMusic();
  await new Promise((r) => setTimeout(r, 0));
  calls.length = 0;
  session = 0;
  document.body.replaceChildren();
  localStorage.clear();
  setToken("tok");
  history.replaceState(null, "", "/");
  location.hash = "";
  await new Promise((r) => setTimeout(r, 0));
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

describe("music section", () => {
  it("shows Music to adults with albums by default, newest first, sorted and filtered", async () => {
    await at("#/music");
    const r = root();
    await boot(r, { fetch: mockFetch(base()) });
    await until(() => r.querySelector(".grid .poster"));
    expect(r.querySelector("nav [aria-current=page]")!.textContent).toBe("Music");
    expect(text(r.querySelectorAll(".vt a"))).toEqual([
      "Albums",
      "Artists",
      "Songs",
      "Playlists",
      "Stations",
    ]);
    expect(r.querySelector(".vt [aria-current=page]")!.getAttribute("href")).toBe("#/music");
    expect(text(tags(r))).toEqual(["Favorites"]);
    expect(text(r.querySelectorAll(".grid b"))).toEqual(["Blue Train", "In Rainbows"]);
    expect(r.querySelector(".grid .sub")!.textContent).toBe("John Coltrane");
    const sort = r.querySelector<HTMLElement>(".ctl .sortb")!;
    sort.click();
    expect(text(r.querySelectorAll(".sortw [role=menuitemradio]"))).toEqual([
      "Recently added",
      "Title",
      "Artist",
      "Year",
    ]);
    sort.click();
    r.querySelector<HTMLElement>(".ctl .pk")!.click();
    expect(text(r.querySelectorAll(".fcs [role=menuitemradio]"))).toEqual([
      "Any genre",
      "Jazz",
      "Rock",
    ]);
    choose(r, "pk", "Rock");
    expect(text(r.querySelectorAll(".grid b"))).toEqual(["In Rainbows"]);
    choose(r, "pk", "Any genre");
    choose(r, "sortb", "Title");
    expect(text(r.querySelectorAll(".grid b"))).toEqual(["Blue Train", "In Rainbows"]);
    choose(r, "sortb", "Year");
    expect(text(r.querySelectorAll(".grid b"))).toEqual(["In Rainbows", "Blue Train"]);
  });

  const favs = (...f: [number, string][]) => ({
    [`GET /profiles/${uid(1)}/favorites`]: (_: unknown, u: URL) =>
      page(
        f
          .filter(([, k]) => k === u.searchParams.get("kind"))
          .map(([id, kind]) => ({ itemId: uid(id), kind, createdAt: ts })),
      ),
  });
  const favAsked = () => calls.filter((c) => c.key === `GET /profiles/${uid(1)}/favorites`);

  it("filters albums to the profile's favorite albums, never by a favorite song", async () => {
    await at("#/music");
    const r = root();
    await boot(r, { fetch: mockFetch({ ...base(), ...favs([102, "album"], [100, "song"]) }) });
    await until(() => r.querySelector(".grid .poster"));
    expect(favAsked()).toHaveLength(0);
    tags(r)[0].click();
    await until(() => text(r.querySelectorAll(".grid b")).join() === "Blue Train");
    expect(favAsked().map((c) => c.query)).toEqual(["?kind=album&limit=200&offset=0"]);
    expect(location.hash).toBe("#/music?favorites=1");
  });

  it("sorts and filters songs on the server by genre, Favorites on the client", async () => {
    await at("#/music?view=songs&favorites=1");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        ...favs([2, "song"], [4, "song"], [100, "album"]),
        "GET /music/songs": (_: unknown, u: URL) =>
          u.searchParams.get("limit") === "1"
            ? { items: [SONGS[0]], total: 4 }
            : page(u.searchParams.get("genreId") === uid(1) ? SONGS.slice(2) : SONGS),
      }),
    });
    await until(() => r.querySelector(".tracks"));
    expect(text(tags(r))).toEqual(["Favorites"]);
    const names = () =>
      text(r.querySelectorAll(".tracks .tr b")).map((t) => t!.split(/Radiohead/)[0]);
    expect(names()).toEqual(["Bodysnatchers", "Reckoner"]);
    const songs = () => calls.filter((c) => c.key === "GET /music/songs");
    expect(new URLSearchParams(songs()[0].query).get("sort")).toBe("title");
    choose(r, "sortb", "Popular");
    await until(() => songs().some((c) => c.query.includes("sort=popular")));
    expect(localStorage.getItem(`rabbit-ears.sort.${uid(1)}.songs`)).toBe("popular");
    choose(r, "pk", "Rock");
    await until(() => names().join() === "Reckoner");
    expect(new URLSearchParams(songs().at(-1)!.query).get("genreId")).toBe(uid(1));
    expect(location.hash).toBe(`#/music?view=songs&favorites=1&sort=popular&genre=${uid(1)}`);
  });

  it("filters artists by genre on the server and by Favorites", async () => {
    const artist = (id: number, name: string) => ({
      id: uid(id),
      libraryId: uid(3),
      name,
      sortName: name,
      albumCount: 1,
      songCount: 1,
      genres: [{ id: uid(1), name: "Rock" }],
      addedAt: ts,
    });
    await at("#/music?view=artists");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        ...favs([51, "artist"]),
        "GET /music/artists": (_: unknown, u: URL) =>
          page(
            u.searchParams.get("genreId") === uid(1)
              ? [artist(50, "Radiohead")]
              : [artist(51, "Coltrane"), artist(50, "Radiohead")],
          ),
      }),
    });
    await until(() => r.querySelector(".grid .poster"));
    expect(r.querySelector(".sortb")).toBeNull();
    choose(r, "pk", "Rock");
    await until(() => text(r.querySelectorAll(".grid b")).join() === "Radiohead");
    tags(r)[0].click();
    await until(
      () => r.querySelector("section[aria-label=Artists]")!.textContent === "No artists match.",
    );
  });

  it("switches to Artists and Songs with the view tabs", async () => {
    await at("#/music");
    const r = root();
    await boot(r, { fetch: mockFetch(base()) });
    await until(() => r.querySelector(".grid .poster"));
    button(r, "Artists").click();
    await until(() => r.querySelector(".grid .poster b")?.textContent === "Radiohead");
    expect(r.querySelector(".grid .poster")!.getAttribute("href")).toBe(`#/artist/${uid(50)}`);
    expect(r.querySelector(".grid .sub")!.textContent).toBe("9 albums");
    button(r, "Songs").click();
    await until(() => r.querySelector(".tracks"));
    expect(r.querySelectorAll(".tracks .tr")).toHaveLength(4);
    expect(r.querySelector(".tracks .sub")!.textContent).toBe("Radiohead · In Rainbows");
  });

  it("shows what the profile recently played above Albums, and no row when there is none", async () => {
    await at("#/music");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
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
          {
            kind: "artist",
            playedAt: ts,
            artist: {
              id: uid(50),
              libraryId: uid(3),
              name: "Radiohead",
              sortName: "Radiohead",
              albumCount: 9,
              songCount: 112,
              genres: [],
              addedAt: ts,
            },
          },
        ]),
      }),
    });
    await until(() => r.querySelector("[aria-label='Recently played'] .poster"));
    const row = r.querySelector("[aria-label='Recently played']")!;
    expect(row.querySelector("h2")!.textContent).toBe("Recently played");
    expect([...row.querySelectorAll(".poster")].map((a) => a.getAttribute("href"))).toEqual([
      `#/playlist/${uid(9)}`,
      `#/album/${uid(102)}`,
      `#/artist/${uid(50)}`,
    ]);
    expect(text(row.querySelectorAll(".poster b"))).toEqual([
      "Road trip",
      "Blue Train",
      "Radiohead",
    ]);
    expect(row.compareDocumentPosition(r.querySelector("section[aria-label=Albums]")!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(
      calls.find((c) => c.key === `GET /profiles/${uid(1)}/music/recently-played`)!.query,
    ).toBe("?limit=20");
  });

  it("shows no Recently played row when nothing was played", async () => {
    await at("#/music");
    const r = root();
    await boot(r, { fetch: mockFetch(base()) });
    await until(() => r.querySelector("section[aria-label=Albums] .poster"));
    expect(calls.some((c) => c.key === `GET /profiles/${uid(1)}/music/recently-played`)).toBe(true);
    expect(r.querySelector("[aria-label='Recently played']")).toBeNull();
  });

  it("gives kids Music with its own player, and no Playlists view", async () => {
    await at("#/music");
    const r = root();
    await boot(r, {
      fetch: mockFetch({ ...base(2), [`GET /profiles/${uid(2)}/watch-state`]: page([]) }),
    });
    await until(() => r.querySelector("[aria-label='Albums'] .poster"));
    expect(text(r.querySelectorAll("header nav a"))).toEqual([
      "Home",
      "TV",
      "Movies",
      "Music",
      "YouTube",
      "Stations",
    ]);
    expect(text(r.querySelectorAll("nav.vt a"))).toEqual([
      "Albums",
      "Artists",
      "Songs",
      "Stations",
    ]);
    expect(music()).toBeDefined();
  });
});

describe("music playback", () => {
  it("plays an album from a track; the mini player and Now playing follow it", async () => {
    await at(`#/album/${uid(100)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(base()) });
    await until(() => r.querySelector(".tracks"));
    expect(r.querySelector("h1")!.textContent).toBe("In Rainbows");
    expect(r.querySelector(".meta .tag")!.textContent).toBe("Lossless");
    expect(text(r.querySelectorAll("section[aria-label='More by Radiohead'] b"))).toEqual([
      "Kid A",
    ]);
    r.querySelectorAll<HTMLElement>(".tracks .tr")[1].click();
    await until(() => !r.querySelector<HTMLElement>(".mini")?.hidden && music()?.pb);
    const start = calls.find((c) => c.key === "POST /playback/sessions")!.body as {
      itemId: string;
      positionMs: number;
    };
    expect(start).toMatchObject({ itemId: uid(2), positionMs: 0, profileId: uid(1) });
    expect(music()!.audio.getAttribute("src")).toBe("/api/v2/streams/k1/0/file");
    expect(r.querySelector(".mini b")!.textContent).toBe("Bodysnatchers");
    expect(r.querySelector(".mini .sub")!.textContent).toBe("Radiohead · In Rainbows");
    expect(r.querySelector("li[aria-current=true] b")!.textContent).toBe("Bodysnatchers");

    r.querySelector<HTMLElement>(".mini a.np")!.click();
    await until(() => r.querySelector(".np-page .np-info"));
    expect(r.querySelector(".mini")).toBeTruthy();
    expect(r.querySelector(".back")!.getAttribute("href")).toBe(`#/album/${uid(100)}`);
    // Title, artist and album each have their own slot; the stream is not narrated.
    const slots = r.querySelectorAll(".np-text > *");
    expect(text(slots)).toEqual(["Bodysnatchers", "Radiohead", "In Rainbows"]);
    expect(slots[1].getAttribute("href")).toBe(`#/artist/${uid(50)}`);
    expect(slots[2].getAttribute("href")).toBe(`#/album/${uid(100)}`);
    expect(r.querySelector(".np-page .status")).toBeNull();
    expect(r.querySelector(".np-page")!.textContent).not.toContain("Direct play");
    const up = () => text(r.querySelectorAll("section[aria-label='Up next'] .tr b"));
    expect(up()).toEqual(["NudeRadiohead", "ReckonerRadiohead"]);
    expect(r.querySelector(".qhead .sub")!.textContent).toBe(
      "Playing from In Rainbows · 2 songs · 8m",
    );
    expect(r.querySelector(".qhead + ol + p")!.textContent).toBe(
      "Drag a song to reorder. The queue ends after Reckoner.",
    );
    r.querySelector(".qrow .tr")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true }),
    );
    expect(up()).toEqual(["ReckonerRadiohead", "NudeRadiohead"]);
    expect(document.activeElement!.textContent).toContain("Nude");
    r.querySelector<HTMLElement>("[aria-label='Remove Reckoner']")!.click();
    expect(up()).toEqual(["NudeRadiohead"]);
    button(r, "Clear").click();
    expect(r.querySelector("section[aria-label='Up next']")!.textContent).toContain(
      "Nothing up next.",
    );
  });

  it("stars an album, its artist and the song playing, the song on Now playing", async () => {
    const favs = `/profiles/${uid(1)}/favorites`;
    const routes = {
      ...base(),
      [`GET ${favs}`]: (_: unknown, u: URL) =>
        page(
          u.searchParams.get("kind") === "album"
            ? [{ itemId: uid(100), kind: "album", createdAt: ts }]
            : [],
        ),
      [`GET /music/artists/${uid(50)}`]: {
        id: uid(50),
        libraryId: uid(3),
        name: "Radiohead",
        sortName: "Radiohead",
        albumCount: 9,
        songCount: 112,
        genres: [],
        addedAt: ts,
      },
      [`PUT ${favs}/${uid(2)}`]: none,
    };
    const star = () => r.querySelector<HTMLButtonElement>("button.star")!;
    await at(`#/album/${uid(100)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(routes) });
    await until(() => star()?.getAttribute("aria-pressed") === "true" && !star().disabled);
    await at(`#/artist/${uid(50)}`);
    await until(() => r.querySelector("h1")?.textContent === "Radiohead" && !star()?.disabled);
    expect(star().getAttribute("aria-pressed")).toBe("false");
    await at(`#/album/${uid(100)}`);
    await until(() => r.querySelector(".tracks"));
    r.querySelectorAll<HTMLElement>(".tracks .tr")[1].click();
    await until(() => music()?.pb);
    r.querySelector<HTMLElement>(".mini a.np")!.click();
    await until(() => r.querySelector(".np-page") && star() && !star().disabled);
    expect(star().getAttribute("aria-pressed")).toBe("false");
    star().click();
    await until(() => star().getAttribute("aria-pressed") === "true");
    expect(calls.some((c) => c.key === `PUT ${favs}/${uid(2)}`)).toBe(true);
    // Shuffle and Repeat repaint their own pressed state, never the star's.
    const named = (label: string) =>
      r.querySelector<HTMLElement>(`.actions [aria-label=${label}]`)!;
    for (const label of ["Shuffle", "Repeat"]) {
      expect(named(label).textContent).toBe("");
      expect(named(label).title).toBe(label);
    }
    named("Repeat").click();
    named("Repeat").click();
    expect(star().getAttribute("aria-pressed")).toBe("true");
  });

  it("flips the art to the file details and back, and forgets the choice on leaving", async () => {
    await at(`#/album/${uid(100)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(base()) });
    await until(() => r.querySelector(".tracks"));
    button(r, "Play").click();
    await until(() => music()?.pb);
    r.querySelector<HTMLElement>(".mini a.np")!.click();
    await until(() => r.querySelector(".np-info"));
    const info = () => r.querySelector<HTMLElement>(".np-info")!;
    const panel = () => r.querySelector<HTMLElement>(".np-details");
    expect(panel()).toBeNull();
    expect(r.querySelector(".np-art .art")).toBeTruthy();
    expect(info().getAttribute("aria-pressed")).toBe("false");

    info().click();
    expect(r.querySelector(".np-art .art")).toBeNull();
    expect(info().getAttribute("aria-pressed")).toBe("true");
    expect(text(panel()!.querySelectorAll("h2"))).toEqual(["Source", "Delivered"]);
    expect(text(panel()!.querySelectorAll("dt"))).toEqual([
      "Format",
      "Bitrate",
      "Sample rate",
      "Channels",
      "Size",
      "Playback",
      "Codec",
    ]);
    expect(text(panel()!.querySelectorAll("dd"))).toEqual([
      "LosslessFLAC",
      "900 kb/s",
      "44.1 kHz",
      "Stereo",
      "27.0 MB",
      "Direct play",
      "FLAC",
    ]);
    expect(panel()!.querySelector(".ok")!.textContent).toBe("Direct play");

    // The art itself is a target too.
    panel()!.click();
    expect(panel()).toBeNull();
    expect(r.querySelector(".np-art .art")).toBeTruthy();

    info().click();
    await at(`#/album/${uid(100)}`);
    await until(() => r.querySelector(".tracks"));
    r.querySelector<HTMLElement>(".mini a.np")!.click();
    await until(() => r.querySelector(".np-info"));
    expect(panel()).toBeNull();
  });

  it("offers no details when the stream carries none", async () => {
    await at(`#/album/${uid(100)}`);
    const r = root();
    const noAudio = () => ({ ...stream(), audio: undefined });
    await boot(r, { fetch: mockFetch({ ...base(), "POST /playback/sessions": noAudio }) });
    await until(() => r.querySelector(".tracks"));
    button(r, "Play").click();
    await until(() => music()?.pb);
    r.querySelector<HTMLElement>(".mini a.np")!.click();
    await until(() => r.querySelector(".np-text"));
    expect(r.querySelector(".np-art .art")).toBeTruthy();
    expect(r.querySelector(".np-info")).toBeNull();
  });

  it("ends a finished song's session at its end and starts the next one", async () => {
    await at(`#/album/${uid(100)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(base()) });
    await until(() => r.querySelector(".tracks"));
    button(r, "Play").click();
    await until(() => music()?.pb);
    const m = music()!;
    Object.defineProperty(m.audio, "currentTime", { configurable: true, value: 240 });
    m.audio.dispatchEvent(new Event("ended"));
    await until(() => calls.filter((c) => c.key === "POST /playback/sessions").length === 2);
    const end = calls.find((c) => c.key === `DELETE /playback/sessions/${uid(1)}`)!;
    expect(end.query).toBe("?positionMs=240000");
    expect(
      (calls.filter((c) => c.key === "POST /playback/sessions")[1].body as { itemId: string })
        .itemId,
    ).toBe(uid(2));
  });

  it("starts a song again at its position when the server has ended its session", async () => {
    await at(`#/album/${uid(100)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(base()) });
    await until(() => r.querySelector(".tracks"));
    button(r, "Play").click();
    await until(() => music()?.pb);
    const m = music()!;
    Object.defineProperty(m.audio, "currentTime", { configurable: true, value: 42 });
    m.audio.dispatchEvent(new Event("error"));
    await until(() => m.audio.getAttribute("src") === "/api/v2/streams/k2/0/file");
    expect(calls.filter((c) => c.key === "POST /playback/sessions")[1].body).toMatchObject({
      itemId: uid(1),
      positionMs: 42_000,
    });
    expect(r.querySelector(".mini .sub")!.textContent).toBe("Radiohead · In Rainbows");
  });

  it("ends the song's session at its position when the page goes away", async () => {
    await at(`#/album/${uid(100)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(base()) });
    await until(() => r.querySelector(".tracks"));
    button(r, "Play").click();
    await until(() => music()?.pb);
    Object.defineProperty(music()!.audio, "currentTime", { configurable: true, value: 42 });
    window.dispatchEvent(new Event("pagehide"));
    await until(() => calls.some((c) => c.key === `DELETE /playback/sessions/${uid(1)}`));
    expect(calls.find((c) => c.key === `DELETE /playback/sessions/${uid(1)}`)!.query).toBe(
      "?positionMs=42000",
    );
  });

  it("Stop ends the song, empties the queue and hides the mini player", async () => {
    await at(`#/album/${uid(100)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(base()) });
    await until(() => r.querySelector(".tracks"));
    button(r, "Play").click();
    await until(() => music()?.pb);
    const mini = r.querySelector<HTMLElement>(".mini")!;
    expect(
      [...mini.querySelectorAll(".mctl button")].map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Previous", "Play", "Next", "Stop"]);
    mini.querySelector<HTMLElement>("[aria-label=Stop]")!.click();
    await until(() => calls.some((c) => c.key === `DELETE /playback/sessions/${uid(1)}`));
    expect(mini.hidden).toBe(true);
    expect(music()!.q.current).toBeUndefined();
    expect(music()!.audio.getAttribute("src")).toBeNull();
  });

  it("hides the mini player when the last song ends", async () => {
    await at(`#/album/${uid(100)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(base()) });
    await until(() => r.querySelector(".tracks"));
    r.querySelectorAll<HTMLElement>(".tracks .tr")[3].click();
    await until(() => music()?.pb);
    music()!.audio.dispatchEvent(new Event("ended"));
    await until(() => r.querySelector<HTMLElement>(".mini")!.hidden);
  });

  it("remembers the music volume on this device", async () => {
    await at(`#/album/${uid(100)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(base()) });
    await until(() => r.querySelector(".tracks"));
    button(r, "Play").click();
    await until(() => music()?.pb);
    const vol = r.querySelector<HTMLInputElement>(".mini input[aria-label=Volume]")!;
    vol.value = "0.4";
    vol.dispatchEvent(new Event("input"));
    expect(music()!.audio.volume).toBe(0.4);
    await until(() => localStorage.getItem("rabbit-ears.volume") === "0.4");
    resetMusic();
    document.body.replaceChildren();
    const again = root();
    await boot(again, { fetch: mockFetch(base()) });
    expect(music()!.audio.volume).toBe(0.4);
  });

  it("pauses music for the video player and keeps the mini player off it", async () => {
    await at(`#/album/${uid(100)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(base()) });
    await until(() => r.querySelector(".tracks"));
    button(r, "Play").click();
    await until(() => music()?.pb);
    const paused = vi.spyOn(music()!.audio, "pause");
    await at(`#/play/${uid(30)}`);
    expect(paused).toHaveBeenCalled();
    expect(r.querySelector(".mini")).toBeNull();
  });
});

describe("playlists", () => {
  const pl = (id: number, name: string, kind = "music") => ({
    id: uid(id),
    profileId: uid(1),
    access: "owner",
    name,
    kind,
    itemCount: 2,
    durationMs: 480_000,
    artItemId: uid(1),
    createdAt: ts,
    modifiedAt: ts,
  });
  const entry = (id: number, s: ReturnType<typeof song>, position: number) => ({
    id: uid(id),
    playlistId: uid(9),
    position,
    itemId: s.id,
    kind: "song",
    itemCount: 1,
    durationMs: s.durationMs,
    song: s,
    addedAt: ts,
  });

  it("lists music playlists under the Playlists tab and creates one", async () => {
    await at("#/music?view=playlists");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        [`GET /profiles/${uid(1)}/playlists`]: page([pl(9, "Road trip")]),
        [`POST /profiles/${uid(1)}/playlists`]: pl(10, "Late night"),
        [`GET /profiles/${uid(1)}/playlists/${uid(10)}`]: { ...pl(10, "Late night"), itemCount: 0 },
        [`GET /profiles/${uid(1)}/playlists/${uid(10)}/entries`]: page([]),
        [`GET /profiles/${uid(1)}/playlists/${uid(10)}/play-order`]: page([]),
      }),
    });
    await until(() => r.querySelector(".grid .poster"));
    expect(calls.find((c) => c.key === `GET /profiles/${uid(1)}/playlists`)!.query).toContain(
      "kind=music",
    );
    expect(r.querySelector(".grid .sub")!.textContent).toBe("2 songs");
    expect(button(r, "New smart playlist")).toBeUndefined();
    button(r, "New playlist").click();
    const dlg = document.querySelector("[role=dialog]")!;
    expect(dlg.querySelector<HTMLInputElement>("input[role=switch]")!.checked).toBe(false);
    dlg.querySelector("input")!.value = "Late night";
    dlg.querySelector("form")!.requestSubmit();
    await until(() => r.querySelector("h1")?.textContent === "Late night");
    expect(calls.find((c) => c.key === `POST /profiles/${uid(1)}/playlists`)!.body).toEqual({
      name: "Late night",
      kind: "music",
    });
    expect(calls.some((c) => c.key.endsWith("/rules"))).toBe(false);
    expect(r.textContent).toContain("Nothing here yet.");
  });

  describe("smart", () => {
    const P = `/profiles/${uid(1)}/playlists`;
    const rules = {
      match: "all",
      groups: [
        { match: "all", conditions: [{ field: "artist", operator: "is", text: "Radiohead" }] },
      ],
    };
    // Names the playlist in New playlist with Smart on; the rule editor follows, without a name.
    const start = async (r: HTMLElement, name: string) => {
      await until(() => button(r, "New playlist"));
      expect(button(r, "New smart playlist")).toBeUndefined();
      button(r, "New playlist").click();
      const named = document.querySelector("[role=dialog]")!;
      named.querySelector<HTMLInputElement>("input[type=text]")!.value = name;
      named.querySelector<HTMLInputElement>("input[role=switch][aria-label=Smart]")!.click();
      named.querySelector("form")!.requestSubmit();
      await until(() => document.querySelector("[role=dialog] select[aria-label=Field]"));
      const dlg = document.querySelector("[role=dialog]")!;
      expect(dlg.querySelector("h1")!.textContent).toBe("New smart playlist");
      expect(dlg.querySelector("input[name=name]")).toBeNull();
      expect(calls.some((c) => c.key === `POST ${P}`)).toBe(false);
      return dlg;
    };
    const fill = (dlg: Element, artist: string) => {
      const f = dlg.querySelector<HTMLSelectElement>("select[aria-label=Field]")!;
      f.value = "artist";
      f.dispatchEvent(new Event("change"));
      const v = dlg.querySelector<HTMLInputElement>("input[aria-label=Value]")!;
      v.value = artist;
      v.dispatchEvent(new Event("input"));
    };

    it("creates a smart playlist, then gives it rules, and opens it", async () => {
      await at("#/music?view=playlists");
      const r = root();
      await boot(r, {
        fetch: mockFetch({
          ...base(),
          [`GET ${P}`]: page([]),
          [`POST ${P}`]: pl(10, "Only Radiohead"),
          [`PUT ${P}/${uid(10)}/rules`]: rules,
          [`GET ${P}/${uid(10)}`]: { ...pl(10, "Only Radiohead"), smart: true },
          [`GET ${P}/${uid(10)}/entries`]: page([]),
          [`GET ${P}/${uid(10)}/play-order`]: page([]),
        }),
      });
      const dlg = await start(r, "Only Radiohead");
      expect(dlg.querySelector<HTMLSelectElement>("select[aria-label=Kind]")!.value).toBe("music");
      fill(dlg, "Radiohead");
      dlg.querySelector("form")!.requestSubmit();
      await until(() => r.querySelector("h1")?.textContent?.startsWith("Only Radiohead"));
      expect(calls.find((c) => c.key === `POST ${P}`)!.body).toEqual({
        name: "Only Radiohead",
        kind: "music",
      });
      expect(calls.find((c) => c.key === `PUT ${P}/${uid(10)}/rules`)!.body).toEqual({
        ...rules,
        order: { descending: false },
      });
    });

    it("deletes the new playlist when its rules are refused and keeps the sheet open", async () => {
      await at("#/music?view=playlists");
      const r = root();
      await boot(r, {
        fetch: mockFetch({
          ...base(),
          [`GET ${P}`]: page([]),
          [`POST ${P}`]: pl(10, "Only Radiohead"),
          [`PUT ${P}/${uid(10)}/rules`]: () =>
            json(
              {
                code: "bad_request",
                message: "bad",
                fields: [{ field: "groups.0.conditions.0.text", message: "Too long." }],
              },
              400,
            ),
          [`DELETE ${P}/${uid(10)}`]: none,
        }),
      });
      const dlg = await start(r, "Only Radiohead");
      fill(dlg, "Radiohead");
      dlg.querySelector("form")!.requestSubmit();
      await until(() => calls.some((c) => c.key === `DELETE ${P}/${uid(10)}`));
      await until(() => dlg.querySelector(".rulerow .err:not([hidden])"));
      expect(dlg.querySelector(".rulerow .err")!.textContent).toBe("Too long.");
      expect(document.querySelector("[role=dialog]")).toBe(dlg);
    });

    it("shows a smart playlist with its badge, no drag or remove, and edits its rules", async () => {
      await at(`#/playlist/${uid(9)}`);
      const r = root();
      await boot(r, {
        fetch: mockFetch({
          ...base(),
          [`GET ${P}/${uid(9)}`]: { ...pl(9, "Only Radiohead"), smart: true },
          [`GET ${P}/${uid(9)}/entries`]: page([entry(1, SONGS[0], 0), entry(2, SONGS[2], 1)]),
          [`GET ${P}/${uid(9)}/play-order`]: page([]),
          [`GET ${P}/${uid(9)}/rules`]: rules,
          [`PUT ${P}/${uid(9)}/rules`]: rules,
        }),
      });
      await until(() => r.querySelector(".tracks"));
      expect(r.querySelector("h1 [role=img][aria-label='Smart Playlist']")).toBeTruthy();
      expect(r.querySelector("[aria-label^='Remove ']")).toBeNull();
      expect(r.querySelector("[draggable=true]")).toBeNull();
      expect(r.textContent).not.toContain("Drag a row");
      button(r, "Edit rules…").click();
      await until(() => document.querySelector("[role=dialog]"));
      const dlg = document.querySelector("[role=dialog]")!;
      expect(dlg.querySelector<HTMLSelectElement>("select[aria-label=Kind]")!.disabled).toBe(true);
      expect(dlg.querySelector<HTMLInputElement>("input[aria-label=Value]")!.value).toBe(
        "Radiohead",
      );
      dlg.querySelector("form")!.requestSubmit();
      await until(() => calls.some((c) => c.key === `PUT ${P}/${uid(9)}/rules`));
      // The name did not change, so the playlist itself is not written.
      expect(calls.some((c) => c.key === `PUT ${P}/${uid(9)}`)).toBe(false);
    });

    it("leaves smart playlists and stations out of Add to playlist and Add to station", async () => {
      await at(`#/album/${uid(100)}`);
      const r = root();
      const station = (id: number, name: string, smart: boolean) => ({
        id: uid(id),
        name,
        kind: "music",
        mine: true,
        playlistId: uid(id + 50),
        smart,
      });
      await boot(r, {
        fetch: mockFetch({
          ...base(),
          [`GET ${P}`]: page([pl(9, "Road trip"), { ...pl(10, "Only Radiohead"), smart: true }]),
          "GET /stations": page([station(20, "Hand picked", false), station(21, "Ruled", true)]),
        }),
      });
      await until(() => button(r, "Add to playlist"));
      button(r, "Add to playlist").click();
      await until(() => document.querySelector(".choices button"));
      expect(text(document.querySelectorAll(".choices button"))).toEqual(["Road trip"]);
      document.body.querySelector(".scrim")!.remove();
      button(r, "Add to station").click();
      await until(() => document.querySelector(".choices button"));
      expect(text(document.querySelectorAll(".choices button"))).toEqual(["Hand picked"]);
    });
  });

  it("plays, reorders, removes, renames and deletes on the playlist page", async () => {
    let entries = [entry(1, SONGS[0], 0), entry(2, SONGS[2], 1)];
    await at(`#/playlist/${uid(9)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        [`GET /profiles/${uid(1)}/playlists/${uid(9)}`]: pl(9, "Road trip"),
        [`GET /profiles/${uid(1)}/playlists/${uid(9)}/entries`]: () => page(entries),
        [`GET /profiles/${uid(1)}/playlists/${uid(9)}/play-order`]: () =>
          page(
            entries.map((e) => ({ entryId: e.id, itemId: e.itemId, kind: "song", song: e.song })),
          ),
        [`PUT /profiles/${uid(1)}/playlists/${uid(9)}/entries/${uid(2)}`]: () => (
          (entries = [entries[1], entries[0]]),
          entries[0]
        ),
        [`DELETE /profiles/${uid(1)}/playlists/${uid(9)}/entries/${uid(1)}`]: () => (
          (entries = entries.filter((e) => e.id !== uid(1))),
          none()
        ),
        [`PUT /profiles/${uid(1)}/playlists/${uid(9)}`]: pl(9, "Drive"),
        [`DELETE /profiles/${uid(1)}/playlists/${uid(9)}`]: none,
        [`GET /profiles/${uid(1)}/playlists`]: page([]),
      }),
    });
    await until(() => r.querySelector(".tracks"));
    expect(r.querySelector(".meta")!.textContent).toBe("2 songs8m");
    const titles = () =>
      text(r.querySelectorAll(".tracks .tr b")).map((t) => t!.split("Radiohead")[0]);
    expect(titles()).toEqual(["15 Step", "Nude"]);

    button(r, "Play").click();
    await until(() => music()?.pb);
    expect(calls.find((c) => c.key === "POST /playback/sessions")!.body).toMatchObject({
      itemId: uid(1),
      playlistId: uid(9),
    });
    expect(music()!.q.upNext.map((s) => s.id)).toEqual([uid(3)]);

    r.querySelectorAll(".qrow .tr")[1].dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true }),
    );
    await until(() => titles()[0] === "Nude");
    expect(
      calls.find((c) => c.key === `PUT /profiles/${uid(1)}/playlists/${uid(9)}/entries/${uid(2)}`)!
        .body,
    ).toEqual({
      itemId: uid(3),
      position: 0,
    });

    r.querySelector<HTMLElement>("[aria-label='Remove 15 Step']")!.click();
    await until(() => titles().length === 1);

    button(r, "Rename").click();
    let dlg = document.querySelector("[role=dialog]")!;
    expect(dlg.querySelector("input")!.value).toBe("Road trip");
    dlg.querySelector("input")!.value = "Drive";
    dlg.querySelector("form")!.requestSubmit();
    await until(() => calls.some((c) => c.key === `PUT /profiles/${uid(1)}/playlists/${uid(9)}`));
    expect(
      calls.find((c) => c.key === `PUT /profiles/${uid(1)}/playlists/${uid(9)}`)!.body,
    ).toEqual({
      name: "Drive",
      kind: "music",
    });

    await until(() => !document.querySelector("[role=dialog]"));
    button(r, "Delete").click();
    dlg = document.querySelector("[role=dialog]")!;
    button(dlg, "Delete").click();
    await until(() => location.hash === "#/music?view=playlists");
    expect(calls.some((c) => c.key === `DELETE /profiles/${uid(1)}/playlists/${uid(9)}`)).toBe(
      true,
    );
  });

  it("adds a movie to a movies playlist from its details; kids get no button", async () => {
    const movie = {
      id: uid(30),
      libraryId: uid(1),
      kind: "movie",
      parsedTitle: "Dune",
      addedAt: ts,
      createdAt: ts,
      modifiedAt: ts,
    };
    const routes = {
      ...base(),
      [`GET /items/${uid(30)}`]: movie,
      "GET /media-files": page([]),
      [`GET /items/${uid(30)}/credits`]: { cast: [], crew: [] },
      [`GET /profiles/${uid(1)}/playlists`]: page([pl(5, "Weekend", "movies")]),
      [`POST /profiles/${uid(1)}/playlists/${uid(5)}/entries`]: {
        ...entry(1, SONGS[0], 0),
        itemId: uid(30),
      },
    };
    await at(`#/movie/${uid(30)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(routes) });
    await until(() => button(r, "Add to playlist"));
    button(r, "Add to playlist").click();
    await until(() => document.querySelector("[role=dialog] .choices button"));
    expect(calls.find((c) => c.key === `GET /profiles/${uid(1)}/playlists`)!.query).toContain(
      "kind=movies",
    );
    button(document.querySelector("[role=dialog]")!, "Weekend").click();
    await until(() => button(r, "Added to Weekend"));
    expect(
      calls.find((c) => c.key === `POST /profiles/${uid(1)}/playlists/${uid(5)}/entries`)!.body,
    ).toEqual({
      itemId: uid(30),
    });
    expect(document.querySelector("[role=dialog]")).toBeNull();

    document.body.replaceChildren();
    const kid = root();
    await boot(kid, {
      fetch: mockFetch({
        ...routes,
        "GET /me": me(2),
        [`GET /profiles/${uid(2)}/watch-state`]: page([]),
      }),
    });
    await until(() => kid.querySelector("h1"));
    expect(button(kid, "Add to playlist")).toBeUndefined();
  });

  const media = (id: number, kind: string, extra = {}) => ({
    id: uid(id),
    libraryId: uid(1),
    kind,
    parsedTitle: `T${id}`,
    addedAt: ts,
    createdAt: ts,
    modifiedAt: ts,
    ...extra,
  });
  const show = media(10, "show");
  const season = media(11, "season", { parentId: uid(10), seasonNumber: 1 });
  const ep = media(21, "episode", { parentId: uid(11), seasonNumber: 1, episodeNumber: 1 });
  const TREE = {
    "GET /items": (_: unknown, u: URL) => {
      const k = u.searchParams.get("kind");
      return page(k === "show" ? [show] : k === "season" ? [season] : k === "episode" ? [ep] : []);
    },
    [`GET /items/${uid(10)}`]: show,
    [`GET /items/${uid(11)}`]: season,
    [`GET /items/${uid(21)}`]: ep,
  };

  it.each([
    [`#/show/${uid(10)}`, "tv", "Weekend"],
    [`#/season/${uid(11)}`, "tv", "Weekend"],
    [`#/episode/${uid(21)}`, "tv", "Weekend"],
    [`#/artist/${uid(50)}`, "music", "Road trip"],
    [`#/album/${uid(100)}`, "music", "Road trip"],
  ])("offers Add to playlist on %s from %s playlists only", async (hash, kind, name) => {
    await at(hash);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        ...TREE,
        [`GET /items/${uid(10)}/credits`]: { cast: [], crew: [] },
        "GET /media-files": page([]),
        [`GET /music/artists/${uid(50)}`]: {
          id: uid(50),
          libraryId: uid(3),
          name: "Radiohead",
          sortName: "Radiohead",
          albumCount: 9,
          songCount: 112,
          genres: [],
          addedAt: ts,
        },
        [`GET /profiles/${uid(1)}/playlists`]: page([pl(5, name, kind)]),
      }),
    });
    await until(() => button(r, "Add to playlist"));
    button(r, "Add to playlist").click();
    await until(() => document.querySelector("[role=dialog] .choices button"));
    expect(calls.find((c) => c.key === `GET /profiles/${uid(1)}/playlists`)!.query).toContain(
      `kind=${kind}`,
    );
  });

  it.each([
    ["movies", "movie", "#/movies"],
    ["tv", "episode", "#/tv"],
  ])(
    "lists %s playlists under the Playlists tab and makes one of that type",
    async (kind, noun, hash) => {
      await at(`${hash}?view=playlists`);
      const r = root();
      await boot(r, {
        fetch: mockFetch({
          ...base(),
          ...TREE,
          [`GET /profiles/${uid(1)}/playlists`]: page([pl(9, "Weekend", kind)]),
          [`POST /profiles/${uid(1)}/playlists`]: pl(10, "Late", kind),
          [`GET /profiles/${uid(1)}/playlists/${uid(10)}`]: {
            ...pl(10, "Late", kind),
            itemCount: 0,
          },
          [`GET /profiles/${uid(1)}/playlists/${uid(10)}/entries`]: page([]),
          [`GET /profiles/${uid(1)}/playlists/${uid(10)}/play-order`]: page([]),
        }),
      });
      await until(() => r.querySelector(".grid .poster"));
      expect(calls.find((c) => c.key === `GET /profiles/${uid(1)}/playlists`)!.query).toContain(
        `kind=${kind}`,
      );
      expect(r.querySelector(".vt [aria-current=page]")!.textContent).toBe("Playlists");
      expect(r.querySelector(".grid .sub")!.textContent).toBe(`2 ${noun}s`);
      button(r, "New playlist").click();
      const dlg = document.querySelector("[role=dialog]")!;
      dlg.querySelector("input")!.value = "Late";
      dlg.querySelector("form")!.requestSubmit();
      await until(() => r.querySelector("h1")?.textContent === "Late");
      expect(calls.find((c) => c.key === `POST /profiles/${uid(1)}/playlists`)!.body).toEqual({
        name: "Late",
        kind,
      });
    },
  );

  it.each([
    [`#/season/${uid(11)}`, "tv"],
    [`#/episode/${uid(21)}`, "tv"],
    [`#/artist/${uid(50)}`, "music"],
    [`#/album/${uid(100)}`, "music"],
    ["#/now-playing", "music"],
  ])("offers Add to station on %s from the adult's own %s stations", async (hash, kind) => {
    await at(hash === "#/now-playing" ? "#/" : hash);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        ...TREE,
        "GET /media-files": page([]),
        [`GET /music/artists/${uid(50)}`]: {
          id: uid(50),
          libraryId: uid(3),
          name: "Radiohead",
          sortName: "Radiohead",
          albumCount: 9,
          songCount: 112,
          genres: [],
          addedAt: ts,
        },
        "GET /stations": page([
          { id: uid(4), name: "Mine", kind, mine: true, playlistId: uid(40) },
          { id: uid(5), name: "Theirs", kind, mine: false, playlistId: uid(50) },
        ]),
      }),
    });
    if (hash === "#/now-playing") {
      await until(() => music());
      await music()!.play(SONGS, 0, "In Rainbows", `#/album/${uid(100)}`);
      await at("#/now-playing");
    }
    await until(() => button(r, "Add to station"));
    button(r, "Add to station").click();
    await until(() => document.querySelector("[role=dialog] .choices button"));
    expect(calls.findLast((c) => c.key === "GET /stations")!.query).toContain(`kind=${kind}`);
    expect(text(document.querySelectorAll("[role=dialog] .choices button"))).toEqual(["Mine"]);
  });

  it("asks Reschedule now? once something goes into a station, and Later leaves the schedule", async () => {
    await at(`#/album/${uid(100)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        ...TREE,
        "GET /media-files": page([]),
        "GET /stations": page([
          { id: uid(4), name: "Mine", kind: "music", mine: true, playlistId: uid(40) },
        ]),
        [`POST /profiles/${uid(1)}/playlists/${uid(40)}/entries`]: { id: uid(1) },
      }),
    });
    await until(() => button(r, "Add to station"));
    button(r, "Add to station").click();
    await until(() => document.querySelector("[role=dialog] .choices button"));
    button(document.querySelector("[role=dialog] .choices")!, "Mine").click();
    await until(
      () => document.querySelector("[role=dialog] h1")?.textContent === "Reschedule now?",
    );
    button(document.querySelector("[role=dialog]")!, "Later").click();
    await until(() => !document.querySelector("[role=dialog]"));
    expect(calls.some((c) => c.key === `POST /stations/${uid(4)}/reschedule`)).toBe(false);
  });

  it("shows a container entry as one row and plays the play order from its first row", async () => {
    const tv = { ...pl(9, "Binge", "tv"), itemCount: 13 };
    await at(`#/playlist/${uid(9)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        [`GET /profiles/${uid(1)}/playlists/${uid(9)}`]: tv,
        [`GET /profiles/${uid(1)}/playlists/${uid(9)}/entries`]: page([
          {
            id: uid(1),
            playlistId: uid(9),
            position: 0,
            itemId: uid(11),
            kind: "season",
            itemCount: 12,
            durationMs: 3_600_000,
            item: media(11, "season", { parentId: uid(10), seasonNumber: 1 }),
            show: media(10, "show", { parsedTitle: "Slow Burn" }),
            addedAt: ts,
          },
          {
            id: uid(2),
            playlistId: uid(9),
            position: 1,
            itemId: uid(30),
            kind: "episode",
            itemCount: 1,
            durationMs: 1_800_000,
            item: media(30, "episode", { seasonNumber: 2, episodeNumber: 4 }),
            show: media(31, "show"),
            addedAt: ts,
          },
        ]),
        [`GET /profiles/${uid(1)}/playlists/${uid(9)}/play-order`]: page([
          { entryId: uid(1), itemId: uid(21), kind: "episode" },
          { entryId: uid(2), itemId: uid(30), kind: "episode" },
        ]),
      }),
    });
    await until(() => r.querySelector(".tracks"));
    expect(text(r.querySelectorAll(".tracks .tr b"))[0]).toBe("Slow Burn · Season 112 episodes");
    expect(r.querySelector(".meta")!.textContent).toBe("13 episodes8m");
    expect(r.querySelectorAll(".qrow").length).toBe(2);
    button(r, "Play").click();
    await until(() => location.hash === `#/play/${uid(21)}?playlist=${uid(9)}&n=0`);
  });
});

describe("album and artist controls", () => {
  const favs = `/profiles/${uid(1)}/favorites`;
  const routes = (active = 1) => ({
    ...base(active),
    [`GET /music/artists/${uid(50)}`]: {
      id: uid(50),
      libraryId: uid(3),
      name: "Radiohead",
      sortName: "Radiohead",
      albumCount: 9,
      songCount: 112,
      genres: [],
      addedAt: ts,
    },
    [`GET ${favs}`]: (_: unknown, u: URL) =>
      page(
        u.searchParams.get("kind") === "song"
          ? [{ itemId: uid(2), kind: "song", createdAt: ts }]
          : [],
      ),
    [`PUT ${favs}/${uid(1)}`]: none,
  });
  const open = async (hash: string, fetch = routes()) => {
    await at(hash);
    const r = root();
    await boot(r, { fetch: mockFetch(fetch) });
    await until(() => r.querySelector(".tracks .qrow"));
    return r;
  };
  const label = (e: Element) =>
    e.matches(".dropwrap") ? "More" : (e.getAttribute("aria-label") ?? e.textContent);
  const rows = (b: HTMLElement) => menuRows(b).map((e) => e.textContent);
  const pageMore = (r: ParentNode) =>
    r.querySelector<HTMLElement>(".actions [aria-label=More]") ?? undefined;
  const songMore = (r: ParentNode, i: number) =>
    r.querySelectorAll<HTMLElement>(".qrow")[i].querySelector<HTMLElement>("[aria-label=More]")!;
  const songFavReads = () =>
    calls.filter((c) => c.key === `GET ${favs}` && c.query.includes("kind=song"));

  it.each([`#/album/${uid(100)}`, `#/artist/${uid(50)}`])(
    "orders Play, an icon-only Shuffle, Favorite and More on %s, with no Watched",
    async (hash) => {
      const r = await open(hash);
      const bar = r.querySelector(".actions")!;
      expect([...bar.querySelectorAll(".lead > *, .icons > *")].map(label)).toEqual([
        "Play",
        "Shuffle",
        "Favorite",
        "More",
      ]);
      const shuffle = bar.querySelector<HTMLElement>("[aria-label=Shuffle]")!;
      expect(shuffle.matches("button.btn.s.ico")).toBe(true);
      expect(shuffle.title).toBe("Shuffle");
      expect(shuffle.textContent).toBe("");
      expect(bar.querySelector(".lead .span1")).toBeNull();
      expect(bar.textContent).not.toMatch(/Watched/);
    },
  );

  it("starts a shuffled album from a random song, and Play from the first", async () => {
    const r = await open(`#/album/${uid(100)}`);
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    r.querySelector<HTMLElement>("[aria-label=Shuffle]")!.click();
    await until(() => music()?.pb);
    expect(music()!.q.shuffle).toBe(true);
    expect(music()!.q.current!.id).toBe(uid(3));
    vi.restoreAllMocks();
  });

  it("puts Go to artist, Add to playlist and Add to station in the album's More", async () => {
    const r = await open(`#/album/${uid(100)}`);
    expect(rows(pageMore(r)!)).toEqual(["Go to artist", "Add to playlist", "Add to station"]);
    expect(menuRows(pageMore(r)!)[0].getAttribute("href")).toBe(`#/artist/${uid(50)}`);
  });

  it("puts Add to playlist and Add to station in the artist's More", async () => {
    const r = await open(`#/artist/${uid(50)}`);
    expect(rows(pageMore(r)!)).toEqual(["Add to playlist", "Add to station"]);
    expect(songFavReads().length).toBe(1);
  });

  it("gives a kid no Add rows, and an artist page no More", async () => {
    const album = await open(`#/album/${uid(100)}`, routes(2));
    expect(rows(pageMore(album)!)).toEqual(["Go to artist"]);
    expect(rows(songMore(album, 0))).toEqual(["Go to artist"]);
    document.body.replaceChildren();
    const artist = await open(`#/artist/${uid(50)}`, routes(2));
    expect(pageMore(artist)).toBeUndefined();
    expect(rows(songMore(artist, 0))).toEqual(["Go to album"]);
  });

  it("puts the star after the song length, then More, on every album row", async () => {
    const r = await open(`#/album/${uid(100)}`);
    const lis = [...r.querySelectorAll(".qrow")];
    expect(lis.length).toBe(4);
    for (const li of lis) {
      expect([...li.children].map((c) => c.className.split(" ").at(-1))).toEqual([
        "tr",
        "star",
        "dropwrap",
      ]);
      expect(li.querySelector(".tr")!.lastElementChild!.className).toBe("t");
      expect(li.querySelector(".star")!.getAttribute("aria-label")).toBe("Favorite");
      expect(li.querySelector("[aria-label=More]")!.textContent).toBe("");
    }
  });

  it("reads song favorites once, shows them, and toggles a row's star without starting it", async () => {
    const r = await open(`#/album/${uid(100)}`);
    const stars = [...r.querySelectorAll<HTMLButtonElement>(".qrow .star")];
    expect(stars.map((b) => b.getAttribute("aria-pressed"))).toEqual([
      "false",
      "true",
      "false",
      "false",
    ]);
    expect(stars.every((b) => !b.disabled)).toBe(true);
    stars[0].click();
    await until(() => stars[0].getAttribute("aria-pressed") === "true");
    expect(calls.some((c) => c.key === `PUT ${favs}/${uid(1)}`)).toBe(true);
    expect(songFavReads().length).toBe(1);
    songMore(r, 0).click();
    expect(calls.some((c) => c.key === "POST /playback/sessions")).toBe(false);
    expect(music()?.q.current).toBeUndefined();
  });

  it("shows songs unstarred and enabled when favorites cannot be read", async () => {
    const r = await open(`#/album/${uid(100)}`, {
      ...routes(),
      [`GET ${favs}`]: () => json({}, 500),
    });
    const stars = [...r.querySelectorAll<HTMLButtonElement>(".qrow .star")];
    expect(stars.map((b) => b.getAttribute("aria-pressed"))).toEqual(Array(4).fill("false"));
    expect(stars.some((b) => b.disabled)).toBe(false);
  });

  it("hides the page's own Go to in a song's More", async () => {
    const album = await open(`#/album/${uid(100)}`);
    expect(rows(songMore(album, 0))).toEqual(["Go to artist", "Add to playlist", "Add to station"]);
    expect(menuRows(songMore(album, 0))[0].getAttribute("href")).toBe(`#/artist/${uid(50)}`);
    document.body.replaceChildren();
    const artist = await open(`#/artist/${uid(50)}`);
    expect(rows(songMore(artist, 0))).toEqual(["Go to album", "Add to playlist", "Add to station"]);
    expect(menuRows(songMore(artist, 0))[0].getAttribute("href")).toBe(`#/album/${uid(100)}`);
  });
});
