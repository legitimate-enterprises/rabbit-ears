// Component tests for YouTube and the Movies views: the real pages and generated
// client against a mocked API.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../shared/api";
import { boot } from "../app";
import { inProgress } from "./data";
import {
  at,
  calls,
  choose,
  json,
  menuRows,
  mockFetch,
  none,
  root,
  tag,
  tags,
  until,
} from "../shared/testSupport";
import { uid } from "../api/uid";

vi.mock("hls.js", () => ({
  default: class {
    static isSupported = () => true;
  },
}));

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
/** A menu's shown rows, a rule as "---". */
const rowsOf = (m: Element) =>
  [...m.children]
    .filter((e) => !e.hasAttribute("hidden"))
    .map((e) => (e.getAttribute("role") === "separator" ? "---" : e.textContent));
const channel = (id: number, title: string, extra = {}) => ({
  id: uid(id),
  posterUrl: `/api/v2/artwork/w500/${uid(id)}.jpg`,
  libraryId: uid(5),
  title,
  videoCount: 214,
  unwatchedCount: 12,
  lastVideoOn: new Date().toISOString().slice(0, 10),
  addedAt: ts,
  shownAudience: "adults",
  ...extra,
});
const video = (id: number, title: string, extra = {}) => ({
  id: uid(id),
  posterUrl: `/api/v2/artwork/w500/${uid(id)}.jpg`,
  libraryId: uid(5),
  channelId: uid(40),
  channelTitle: "Workbench Weekly",
  title,
  durationMs: 42 * 60000,
  publishedOn: new Date().toISOString().slice(0, 10),
  watched: false,
  positionMs: 0,
  addedAt: ts,
  ...extra,
});
const base = (active = 1) => ({
  "GET /health": { status: "ok", version: "1.0.0", setupRequired: false },
  "GET /me": me(active),
  [`GET /profiles/${uid(1)}/watch-state`]: page([]),
  [`GET /profiles/${uid(2)}/watch-state`]: page([]),
  [`GET /profiles/${uid(1)}/show-progress`]: page([]),
  [`GET /profiles/${uid(2)}/show-progress`]: page([]),
  "GET /genres": page([]),
  "GET /items": page([]),
  "GET /youtube/channels": page([channel(40, "Workbench Weekly"), channel(41, "Clockwork Corner")]),
  "GET /youtube/videos": page([video(60, "The dishwasher video")]),
  [`GET /youtube/channels/${uid(40)}`]: channel(40, "Workbench Weekly"),
});

beforeEach(async () => {
  window.onhashchange = null;
  calls.length = 0;
  document.body.replaceChildren();
  localStorage.clear();
  history.replaceState(null, "", "/");
  location.hash = "";
  await new Promise((r) => setTimeout(r, 0));
  setToken("tok");
});

describe("YouTube section", () => {
  it("heads the page with its view tabs alone and lists newest videos with the unwatched dot", async () => {
    await at("#/youtube");
    const r = root();
    await boot(r, { fetch: mockFetch(base()) });
    await until(() => r.querySelector(".grid.vids a"));
    expect(r.querySelector(".titlerow")!.textContent).toBe(
      "YouTubeVideosChannelsPlaylistsStations",
    );
    const tile = r.querySelector(".grid.vids a")!;
    expect(tile.getAttribute("href")).toBe(`#/video/${uid(60)}`);
    expect(tile.textContent).toBe("The dishwasher video42m · today · Workbench Weekly");
    expect(tile.querySelector(".dot")).toBeTruthy();
    expect(tile.querySelector("[data-art]")!.getAttribute("data-art")).toBe(
      `/api/v2/artwork/w500/${uid(60)}.jpg`,
    );
    const q = calls.find((c) => c.key === "GET /youtube/videos")!.query;
    expect(q).toContain("sort=newest");
    expect(r.querySelector("nav a[aria-current=page]")!.textContent).toBe("YouTube");
  });

  it("filters on the server by Unwatched, Channel and Sort, kept in the address", async () => {
    await at(`#/youtube?unwatched=1&channel=${uid(41)}&sort=length`);
    const r = root();
    await boot(r, { fetch: mockFetch(base()) });
    await until(() => r.querySelector(".grid.vids a"));
    const q = new URLSearchParams(calls.find((c) => c.key === "GET /youtube/videos")!.query);
    expect(q.get("unwatched")).toBe("true");
    expect(q.get("channelId")).toBe(uid(41));
    expect(q.get("sort")).toBe("length");
    expect([...r.querySelectorAll(".vt a")].map((a) => a.getAttribute("href"))).toEqual([
      "#/youtube",
      "#/youtube?view=channels",
      "#/youtube?view=playlists",
      "#/youtube?view=stations",
    ]);
    expect(r.querySelector(".vt [aria-current=page]")!.textContent).toBe("Videos");
    expect(r.querySelector(".ctl .pk")!.textContent).toBe("Channel: Clockwork Corner");
    expect(r.querySelector(".sortb")!.getAttribute("aria-label")).toBe("Sort: Length");
    expect(tags(r).map((c) => c.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
    calls.length = 0;
    tag(r, "Unwatched").click();
    expect(location.hash).toBe(`#/youtube?channel=${uid(41)}&sort=length`);
    await until(() => calls.some((c) => c.key === "GET /youtube/videos"));
    expect(calls.find((c) => c.key === "GET /youtube/videos")!.query).not.toContain("unwatched");
  });

  it("picks a channel by id, so channels of one title, or titled Any, are all reachable", async () => {
    await at("#/youtube");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        "GET /youtube/channels": page([
          channel(40, "Any"),
          channel(41, "Workbench"),
          channel(42, "Workbench"),
        ]),
      }),
    });
    await until(() => r.querySelector(".grid.vids a"));
    const pick = r.querySelector<HTMLElement>(".ctl .pk")!;
    const nth = (i: number) => {
      pick.click();
      menuRows(pick)[i].click();
    };
    pick.click();
    expect(menuRows(pick).map((e) => e.textContent)).toEqual([
      "Any channel",
      "Any",
      "Workbench",
      "Workbench",
    ]);
    pick.click();
    nth(3);
    expect(location.hash).toBe(`#/youtube?channel=${uid(42)}`);
    nth(1);
    expect(location.hash).toBe(`#/youtube?channel=${uid(40)}`);
    nth(0);
    expect(location.hash).toBe("#/youtube");
  });

  it("reads more videos when the page says there are", async () => {
    await at("#/youtube");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        "GET /youtube/videos": (_: unknown, u: URL) =>
          u.searchParams.get("offset") === "0"
            ? { items: [video(60, "First")], nextOffset: 60 }
            : page([video(61, "Second")]),
      }),
    });
    await until(() => r.querySelector(".grid.vids a"));
    const more = r.querySelector<HTMLButtonElement>("button.more")!;
    expect(more.hidden).toBe(false);
    more.click();
    await until(() => r.querySelectorAll(".grid.vids a").length === 2);
    expect(more.hidden).toBe(true);
  });

  it("asks for a page once when Show more is clicked twice", async () => {
    await at("#/youtube");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        "GET /youtube/videos": (_: unknown, u: URL) =>
          u.searchParams.get("offset") === "0"
            ? { items: [video(60, "First")], nextOffset: 60 }
            : page([video(61, "Second")]),
      }),
    });
    await until(() => r.querySelector(".grid.vids a"));
    const more = r.querySelector<HTMLButtonElement>("button.more")!;
    more.click();
    more.click();
    await until(() => r.querySelectorAll(".grid.vids a").length === 2);
    await new Promise((x) => setTimeout(x, 20));
    expect(r.querySelectorAll(".grid.vids a")).toHaveLength(2);
    expect(calls.filter((c) => c.query.includes("offset=60"))).toHaveLength(1);
  });

  it("marks channels partly watched, and lists only those with some under Unwatched", async () => {
    await at("#/youtube?view=channels&unwatched=1");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        "GET /youtube/channels": page([
          channel(40, "Workbench Weekly"),
          channel(41, "Clockwork Corner", { unwatchedCount: 0 }),
        ]),
      }),
    });
    await until(() => r.querySelector(".grid.sq a"));
    expect(r.querySelectorAll(".grid.sq a").length).toBe(1);
    expect(r.querySelector(".grid.sq a")!.textContent).toBe("Workbench Weekly214 videos");
    expect(r.querySelector(".grid.sq a .dot.half")!.getAttribute("aria-label")).toBe(
      "Partly watched",
    );
    expect(tags(r).map((t) => t.textContent)).toEqual(["Unwatched"]);
    expect(r.querySelector(".ctl .pk")).toBeNull();
  });

  it("sorts channels by their latest video on the server, remembered for the profile", async () => {
    await at("#/youtube?view=channels");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        "GET /youtube/channels": (_: unknown, u: URL) =>
          page(
            u.searchParams.get("sort") === "latest"
              ? [channel(41, "Clockwork Corner"), channel(40, "Workbench Weekly")]
              : [channel(40, "Workbench Weekly"), channel(41, "Clockwork Corner")],
          ),
      }),
    });
    await until(() => r.querySelector(".grid.sq a"));
    const names = () => [...r.querySelectorAll(".grid.sq b")].map((b) => b.textContent);
    expect(names()).toEqual(["Workbench Weekly", "Clockwork Corner"]);
    choose(r, "sortb", "Latest video");
    await until(() => names()[0] === "Clockwork Corner");
    expect(location.hash).toBe("#/youtube?view=channels&sort=latest");
    expect(localStorage.getItem(`rabbit-ears.sort.${uid(1)}.channels`)).toBe("latest");
  });

  it("reads every in-progress video and keeps the favorite ones, never a favorite of another kind", async () => {
    await at("#/youtube?inProgress=1&favorites=1");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        [`GET /profiles/${uid(1)}/favorites`]: (_: unknown, u: URL) =>
          page(
            u.searchParams.get("kind") === "video"
              ? [{ itemId: uid(61), kind: "video", createdAt: ts }]
              : [{ itemId: uid(60), kind: "song", createdAt: ts }],
          ),
        "GET /youtube/videos": (_: unknown, u: URL) =>
          u.searchParams.get("offset") === "0"
            ? { items: [video(60, "First")], nextOffset: 200 }
            : page([video(61, "Second"), video(62, "Third")]),
      }),
    });
    await until(() => r.querySelector(".grid.vids a"));
    expect([...r.querySelectorAll(".grid.vids b")].map((b) => b.textContent)).toEqual(["Second"]);
    const asked = calls.filter((c) => c.key === "GET /youtube/videos");
    expect(asked.map((c) => new URLSearchParams(c.query).get("inProgress"))).toEqual([
      "true",
      "true",
    ]);
    expect(calls.find((c) => c.key.endsWith("/favorites"))!.query).toContain("kind=video");
    expect(r.querySelector("button.more")).toBeNull();
    choose(r, "sortb", "Recently played");
    await until(() => calls.some((c) => c.query.includes("sort=played")));
  });
});

describe("YouTube playlists and stations", () => {
  const P = `/profiles/${uid(1)}/playlists`;
  const pl = (id: number, name: string, extra = {}) => ({
    id: uid(id),
    profileId: uid(1),
    access: "owner",
    name,
    kind: "youtube",
    itemCount: 3,
    durationMs: 0,
    createdAt: ts,
    modifiedAt: ts,
    ...extra,
  });
  const later = (min: number) => new Date(Date.now() + min * 60000).toISOString();
  const clip = (id: number, name: string, startsAt: string) => ({
    itemId: uid(id),
    editionId: uid(id * 10),
    kind: "video",
    startsAt,
    endsAt: new Date(Date.parse(startsAt) + 3_600_000).toISOString(),
    durationMs: 3_600_000,
    video: video(id, name),
  });
  const station = (id: number, name: string, extra = {}) => ({
    id: uid(id),
    name,
    kind: "youtube",
    ownerId: uid(1),
    householdId: uid(1),
    mine: true,
    playlistId: uid(9),
    order: "playlist",
    visibility: "household",
    timing: "continuous",
    days: [],
    times: [],
    onAir: {
      status: "on_air",
      now: clip(60, "The dishwasher video", later(-10)),
      positionMs: 600_000,
      next: clip(61, "Soldering basics", later(50)),
      upNext: [clip(61, "Soldering basics", later(50))],
    },
    createdAt: ts,
    modifiedAt: ts,
    ...extra,
  });
  const labels = (r: ParentNode) => [...r.querySelectorAll(".vt a")].map((a) => a.textContent);
  const button = (r: ParentNode, label: string) =>
    [...r.querySelectorAll<HTMLElement>("button, a, [role=menuitem]")].find(
      (b) => b.textContent === label,
    )!;

  it("gives an adult Playlists and Stations beside Videos and Channels, even with no channel", async () => {
    await at("#/youtube");
    const r = root();
    await boot(r, { fetch: mockFetch({ ...base(), "GET /youtube/channels": page([]) }) });
    await until(() => r.querySelector(".vt"));
    expect(labels(r)).toEqual(["Videos", "Channels", "Playlists", "Stations"]);
    expect([...r.querySelectorAll(".vt a")].map((a) => a.getAttribute("href"))).toEqual([
      "#/youtube",
      "#/youtube?view=channels",
      "#/youtube?view=playlists",
      "#/youtube?view=stations",
    ]);
  });

  it("gives a kid Playlists only once a YouTube playlist is shared, and always Stations", async () => {
    await at("#/youtube");
    const r = root();
    await boot(r, {
      fetch: mockFetch({ ...base(2), [`GET /profiles/${uid(2)}/playlists`]: page([]) }),
    });
    await until(() => r.querySelector(".vt"));
    expect(labels(r)).toEqual(["Videos", "Channels", "Stations"]);
    expect(calls.find((c) => c.key === `GET /profiles/${uid(2)}/playlists`)!.query).toContain(
      "kind=youtube",
    );

    document.body.replaceChildren();
    await at("#/youtube?view=playlists");
    const k = root();
    await boot(k, {
      fetch: mockFetch({
        ...base(2),
        [`GET /profiles/${uid(2)}/playlists`]: page([
          pl(5, "Shop tours", { profileId: uid(1), access: "read", ownerName: "Helga" }),
        ]),
      }),
    });
    await until(() => k.querySelector(".grid .poster"));
    expect(labels(k)).toEqual(["Videos", "Channels", "Playlists", "Stations"]);
    expect(k.querySelector(".grid .poster")!.textContent).toContain("Shared by Helga");
    expect(button(k, "New playlist")).toBeUndefined();
  });

  it("lists YouTube playlists as tiles and creates one of kind youtube", async () => {
    await at("#/youtube?view=playlists");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        [`GET ${P}`]: page([pl(9, "Shop tours")]),
        [`POST ${P}`]: pl(10, "Late night"),
        [`GET ${P}/${uid(10)}`]: pl(10, "Late night", { itemCount: 0 }),
        [`GET ${P}/${uid(10)}/entries`]: page([]),
        [`GET ${P}/${uid(10)}/play-order`]: page([]),
      }),
    });
    await until(() => r.querySelector(".grid .poster"));
    expect(calls.find((c) => c.key === `GET ${P}`)!.query).toContain("kind=youtube");
    expect(r.querySelector(".vt [aria-current=page]")!.textContent).toBe("Playlists");
    const tile = r.querySelector(".grid .poster")!;
    expect(tile.getAttribute("href")).toBe(`#/playlist/${uid(9)}`);
    expect(tile.textContent).toBe("Shop tours3 videos");
    button(r, "New playlist").click();
    const dlg = document.querySelector("[role=dialog]")!;
    dlg.querySelector("input")!.value = "Late night";
    dlg.querySelector("form")!.requestSubmit();
    await until(() => r.querySelector("h1")?.textContent === "Late night");
    expect(calls.find((c) => c.key === `POST ${P}`)!.body).toEqual({
      name: "Late night",
      kind: "youtube",
    });
    expect(calls.some((c) => c.key.endsWith("/rules"))).toBe(false);
  });

  it("starts a smart YouTube playlist on the YouTube rule fields, with every kind to choose", async () => {
    await at("#/youtube?view=playlists");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        [`GET ${P}`]: page([]),
        [`POST ${P}`]: pl(10, "Long ones"),
        [`PUT ${P}/${uid(10)}/rules`]: { match: "all", groups: [] },
        [`GET ${P}/${uid(10)}`]: pl(10, "Long ones", { smart: true }),
        [`GET ${P}/${uid(10)}/entries`]: page([]),
        [`GET ${P}/${uid(10)}/play-order`]: page([]),
      }),
    });
    await until(() => button(r, "New playlist"));
    button(r, "New playlist").click();
    const named = document.querySelector("[role=dialog]")!;
    named.querySelector<HTMLInputElement>("input[type=text]")!.value = "Long ones";
    named.querySelector<HTMLInputElement>("input[role=switch][aria-label=Smart]")!.click();
    named.querySelector("form")!.requestSubmit();
    await until(() => document.querySelector("[role=dialog] select[aria-label=Field]"));
    const dlg = document.querySelector("[role=dialog]")!;
    const kind = dlg.querySelector<HTMLSelectElement>("select[aria-label=Kind]")!;
    expect(kind.value).toBe("youtube");
    expect([...kind.options].map((o) => o.textContent)).toEqual([
      "Movies",
      "TV",
      "Music",
      "YouTube",
    ]);
    const field = dlg.querySelector<HTMLSelectElement>("select[aria-label=Field]")!;
    expect([...field.options].map((o) => o.value)).toContain("channel");
    expect([...field.options].map((o) => o.value)).not.toContain("artist");
    field.value = "channel";
    field.dispatchEvent(new Event("change"));
    const v = dlg.querySelector<HTMLInputElement>("input[aria-label=Value]")!;
    v.value = "Workbench";
    v.dispatchEvent(new Event("input"));
    dlg.querySelector("form")!.requestSubmit();
    await until(() => calls.some((c) => c.key === `PUT ${P}/${uid(10)}/rules`));
    expect(calls.find((c) => c.key === `POST ${P}`)!.body).toEqual({
      name: "Long ones",
      kind: "youtube",
    });
  });

  it("lists YouTube stations as 16:9 tiles of the video on, and offers an adult a New station", async () => {
    await at("#/youtube?view=stations");
    const r = root();
    await boot(r, {
      fetch: mockFetch({ ...base(), "GET /stations": page([station(4, "Shop TV")]) }),
    });
    await until(() => r.querySelector(".grid.st .wide"));
    expect(calls.find((c) => c.key === "GET /stations")!.query).toContain("kind=youtube");
    expect(labels(r)).toEqual(["Videos", "Channels", "Playlists", "Stations"]);
    expect(r.querySelector(".vt [aria-current=page]")!.textContent).toBe("Stations");
    const tile = r.querySelector(".grid.st .wide")!;
    expect(tile.getAttribute("href")).toBe(`#/station/${uid(4)}`);
    expect(tile.querySelector(".art")!.getAttribute("data-art")).toBe(
      `/api/v2/artwork/w500/${uid(60)}.jpg`,
    );
    expect([...tile.querySelectorAll(".sub")].map((e) => e.textContent)).toEqual([
      "On now: The dishwasher video",
      expect.stringMatching(/^Next: Soldering basics at /),
    ]);
    expect(r.querySelector(".grid.sq")).toBeNull();
    expect(button(r, "New station").getAttribute("href")).toBe("#/station-new?kind=youtube");
  });

  it("lists them for a kid with no way to make one", async () => {
    await at("#/youtube?view=stations");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(2),
        [`GET /profiles/${uid(2)}/playlists`]: page([]),
        "GET /stations": page([station(4, "Shop TV")]),
      }),
    });
    await until(() => r.querySelector(".grid.st .wide"));
    expect(button(r, "New station")).toBeUndefined();
  });

  it("makes a YouTube station with continuous timing, of the video presentation", async () => {
    await at("#/station-new?kind=youtube");
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        "POST /stations": station(8, "Shop TV"),
        [`GET /stations/${uid(8)}`]: station(8, "Shop TV"),
        [`GET /stations/${uid(8)}/schedule`]: page([]),
        [`GET ${P}/${uid(9)}`]: pl(9, "Shop TV"),
        [`GET ${P}/${uid(9)}/entries`]: page([]),
        [`GET ${P}/${uid(9)}/play-order`]: page([]),
      }),
    });
    await until(() => r.querySelector("form.station"));
    const f = r.querySelector("form.station")!;
    expect(f.querySelector<HTMLSelectElement>("select[name=kind]")!.value).toBe("youtube");
    expect(f.querySelector<HTMLSelectElement>("select[name=timing]")!.value).toBe("continuous");
    f.querySelector<HTMLInputElement>("input[name=name]")!.value = "Shop TV";
    (f as HTMLFormElement).requestSubmit();
    await until(() => location.hash === `#/station/${uid(8)}`);
    expect(calls.find((c) => c.key === "POST /stations")!.body).toEqual({
      name: "Shop TV",
      kind: "youtube",
      order: "playlist",
      visibility: "private",
      timing: "continuous",
      days: [],
      times: [],
    });
    await until(() => r.querySelector(".detail .art.st320"));
    expect(r.querySelector(".detail .art.sq240")).toBeNull();
    expect(r.querySelector(".detail .meta")!.textContent).toContain("YouTube station");
    expect(calls.some((c) => c.key === `GET /stations/${uid(8)}/schedule`)).toBe(true);
  });

  it("names the videos of a YouTube station's schedule by their titles", async () => {
    await at(`#/station/${uid(8)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        [`GET /stations/${uid(8)}`]: station(8, "Shop TV"),
        [`GET /stations/${uid(8)}/schedule`]: page([
          clip(60, "The dishwasher video", later(-10)),
          clip(61, "Soldering basics", later(50)),
        ]),
        [`GET ${P}/${uid(9)}`]: pl(9, "Shop TV"),
        [`GET ${P}/${uid(9)}/entries`]: page([]),
        [`GET ${P}/${uid(9)}/play-order`]: page([]),
      }),
    });
    await until(() => r.querySelector("ol.sched"));
    expect([...r.querySelectorAll("ol.sched b")].map((b) => b.textContent)).toEqual([
      "The dishwasher video",
      "Soldering basics",
    ]);
  });

  describe("Add to playlist and Add to station", () => {
    const adds = () => ({
      ...base(),
      [`GET /youtube/videos/${uid(60)}`]: video(60, "The dishwasher video"),
      "GET /media-files": page([]),
      "GET /stations": page([station(4, "Shop TV")]),
      [`GET ${P}`]: page([pl(9, "Shop tours"), pl(10, "Smart one", { smart: true })]),
      [`POST ${P}/${uid(9)}/entries`]: { id: uid(1) },
    });

    it.each([
      ["channel", `#/channel/${uid(40)}`, uid(40)],
      ["video", `#/video/${uid(60)}`, uid(60)],
    ])("from a %s lists YouTube playlists and adds to one", async (_n, hash, id) => {
      await at(hash);
      const r = root();
      await boot(r, { fetch: mockFetch(adds()) });
      await until(() => button(r, "Add to playlist"));
      button(r, "Add to playlist").click();
      await until(() => document.querySelector("[role=dialog] .choices button"));
      expect(calls.find((c) => c.key === `GET ${P}`)!.query).toContain("kind=youtube");
      expect([...document.querySelectorAll(".choices button")].map((b) => b.textContent)).toEqual([
        "Shop tours",
      ]);
      button(document.querySelector("[role=dialog]")!, "Shop tours").click();
      await until(() => calls.some((c) => c.key === `POST ${P}/${uid(9)}/entries`));
      expect(calls.find((c) => c.key === `POST ${P}/${uid(9)}/entries`)!.body).toEqual({
        itemId: id,
      });
    });

    it("from a channel lists YouTube stations and makes one of kind youtube", async () => {
      await at(`#/channel/${uid(40)}`);
      const r = root();
      await boot(r, {
        fetch: mockFetch({
          ...adds(),
          "POST /stations": station(8, "Fresh"),
          [`POST ${P}/${uid(9)}/entries`]: { id: uid(1) },
        }),
      });
      await until(() => button(r, "Add to station"));
      button(r, "Add to station").click();
      await until(() => document.querySelector("[role=dialog] .choices button"));
      expect(calls.find((c) => c.key === "GET /stations")!.query).toContain("kind=youtube");
      const dlg = document.querySelector("[role=dialog]")!;
      dlg.querySelector<HTMLInputElement>("input[type=text]")!.value = "Fresh";
      dlg.querySelector("form")!.requestSubmit();
      await until(() => calls.some((c) => c.key === "POST /stations"));
      expect(calls.find((c) => c.key === "POST /stations")!.body).toEqual({
        name: "Fresh",
        kind: "youtube",
        order: "playlist",
      });
    });
  });
});

describe("Channel", () => {
  const routes = () => ({
    ...base(),
    [`GET /youtube/channels/${uid(40)}`]: channel(40, "Workbench Weekly", {
      overview: "Deep dives on everyday technology.",
    }),
  });

  it("shows counts and videos, and Play starts the newest", async () => {
    await at(`#/channel/${uid(40)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(routes()) });
    await until(() => r.querySelector(".grid.vids a"));
    expect(r.querySelector("h1")!.textContent).toBe("Workbench Weekly");
    expect(r.querySelector(".meta")!.textContent).toBe("214 videos12 unwatchedLast video today");
    expect(r.querySelector("[aria-label=Playlists]")).toBeNull();
    expect(r.querySelector(".grid.vids a")!.textContent).toBe("The dishwasher video42m · today");
    const play = r.querySelector(".actions .btn.p")!;
    expect(play.textContent).toBe("Play");
    expect(play.getAttribute("href")).toBe(`#/play/${uid(60)}`);
    expect(r.querySelector(".actions .span1")).toBeNull();
    expect(
      calls.some((c) => c.key === "GET /youtube/videos" && c.query.includes("sort=newest&limit=1")),
    ).toBe(true);
  });

  it("holds Shuffle, Mark as watched, Favorite and More in the controls row beside Play", async () => {
    await at(`#/channel/${uid(40)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(routes()) });
    await until(() => r.querySelector(".grid.vids a"));
    const row = [...r.querySelectorAll(".detail .actions > :not(.icons), .actions > .icons > *")];
    expect(
      row.map((b) =>
        b.classList.contains("dropwrap") ? "More" : b.getAttribute("aria-label") || b.textContent,
      ),
    ).toEqual(["Play", "Shuffle", "Mark as watched", "Favorite", "More"]);
    expect(r.querySelector(".detail > .info > .dropwrap")).toBeNull();
  });

  it("favorites the channel with its star", async () => {
    await at(`#/channel/${uid(40)}`);
    const r = root();
    const favs = `/profiles/${uid(1)}/favorites`;
    await boot(r, {
      fetch: mockFetch({
        ...routes(),
        [`GET ${favs}`]: { items: [] },
        [`PUT ${favs}/${uid(40)}`]: none,
      }),
    });
    const star = () => r.querySelector<HTMLButtonElement>(".actions button[aria-label=Favorite]");
    await until(() => star() && !star()!.disabled);
    expect(calls.find((c) => c.key === `GET ${favs}`)!.query).toContain("kind=channel");
    star()!.click();
    await until(() => star()!.getAttribute("aria-pressed") === "true");
    expect(calls.some((c) => c.key === `PUT ${favs}/${uid(40)}`)).toBe(true);
  });

  it("marks every video watched, or unwatched once none are left", async () => {
    await at(`#/channel/${uid(40)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...routes(),
        [`PUT /profiles/${uid(1)}/youtube/channels/${uid(40)}/watch-state`]: none,
      }),
    });
    await until(() => r.querySelector(".grid.vids a"));
    r.querySelector<HTMLElement>(".actions [aria-label='Mark as watched']")!.click();
    await until(() =>
      calls.some(
        (c) => c.key === `PUT /profiles/${uid(1)}/youtube/channels/${uid(40)}/watch-state`,
      ),
    );
    expect(calls.find((c) => c.key.startsWith("PUT /profiles"))!.body).toEqual({ watched: true });
  });

  it("lets an adult choose who it is for and allow it for kids on a list; a kid gets neither", async () => {
    await at(`#/channel/${uid(40)}`);
    const r = root();
    const withIvy = {
      ...me(1),
      profiles: [...me(1).profiles, { ...acct(5, "Ivy", "kid"), filterMode: "allow_list" }],
    };
    await boot(r, {
      fetch: mockFetch({
        ...routes(),
        "GET /me": withIvy,
        [`GET /items/${uid(40)}/allowed-for`]: { profileIds: [] },
        [`PUT /items/${uid(40)}/audience`]: none,
        [`PUT /profiles/${uid(5)}/allowed-items/${uid(40)}`]: none,
      }),
    });
    await until(() => r.querySelector(".actions [role=menu] [role=menuitemradio]"));
    expect(rowsOf(r.querySelector(".actions [role=menu][aria-label=More]")!)).toEqual([
      "Watch together",
      "---",
      "Allowed for kids on a list",
      "Ivy",
      "---",
      "Add to playlist",
      "Add to station",
      "---",
      "For",
      "Adults",
      "Everyone",
      "Kids",
    ]);
    r.querySelector<HTMLElement>(".actions [aria-label=More]")!.click();
    const radios = [...r.querySelectorAll<HTMLElement>(".actions [role=menuitemradio]")];
    expect(radios.map((x) => [x.textContent, x.getAttribute("aria-checked")])).toEqual([
      ["Adults", "true"],
      ["Everyone", "false"],
      ["Kids", "false"],
    ]);
    radios[2].click();
    await until(() => calls.some((c) => c.key === `PUT /items/${uid(40)}/audience`));
    expect(calls.find((c) => c.key === `PUT /items/${uid(40)}/audience`)!.body).toEqual({
      audience: "kids",
    });
    const ivy = [...r.querySelectorAll<HTMLElement>("[role=menuitemcheckbox]")].find(
      (e) => e.textContent === "Ivy",
    )!;
    expect(ivy.getAttribute("aria-checked")).toBe("false");
    ivy.click();
    await until(() =>
      calls.some((c) => c.key === `PUT /profiles/${uid(5)}/allowed-items/${uid(40)}`),
    );

    document.body.replaceChildren();
    const kid = root();
    await boot(kid, { fetch: mockFetch({ ...routes(), "GET /me": me(2) }) });
    await until(() => kid.querySelector(".grid.vids a"));
    expect(kid.querySelector("[role=menuitemradio]")).toBeNull();
    expect(rowsOf(kid.querySelector("main [role=menu]")!)).toEqual(["Watch together"]);
  });

  it("keeps the choice and says why when the server refuses it", async () => {
    await at(`#/channel/${uid(40)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...routes(),
        [`GET /youtube/channels/${uid(40)}`]: channel(40, "Workbench Weekly", {
          audience: "everyone",
          shownAudience: "everyone",
        }),
        [`GET /items/${uid(40)}/allowed-for`]: { profileIds: [] },
        [`PUT /items/${uid(40)}/audience`]: () =>
          json({ code: "internal", message: "database is locked" }, 500),
      }),
    });
    await until(() => r.querySelector(".actions [role=menuitemradio]"));
    const radios = [...r.querySelectorAll<HTMLElement>(".actions [role=menuitemradio]")];
    expect(radios[1].getAttribute("aria-checked")).toBe("true");
    radios[2].click();
    await until(() => document.querySelector(".toast"));
    expect(radios.map((x) => x.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
    expect(document.querySelector(".toast")!.textContent).toBe("database is locked");
  });

  it("offers Mark as unwatched when nothing is unwatched", async () => {
    await at(`#/channel/${uid(40)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...routes(),
        [`GET /youtube/channels/${uid(40)}`]: channel(40, "Workbench Weekly", {
          unwatchedCount: 0,
        }),
      }),
    });
    await until(() => r.querySelector(".grid.vids a"));
    expect(r.querySelector(".actions [aria-label='Mark as unwatched']")).not.toBeNull();
  });
});

describe("Video details", () => {
  beforeEach(() => {
    // jsdom has no media capability APIs; the snapshot only needs answers.
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    Object.defineProperty(navigator, "mediaCapabilities", {
      configurable: true,
      value: { decodingInfo: async () => ({ supported: false }) },
    });
  });

  it("sets the channel's audience from a video's More, and a kid gets no row", async () => {
    const fetch = (active: number) =>
      mockFetch({
        ...base(active),
        [`GET /youtube/videos/${uid(60)}`]: video(60, "The dishwasher video"),
        [`GET /youtube/channels/${uid(40)}`]: channel(40, "Workbench Weekly", {
          shownAudience: "everyone",
        }),
        [`PUT /items/${uid(40)}/audience`]: none,
      });
    await at(`#/video/${uid(60)}`);
    const r = root();
    await boot(r, { fetch: fetch(1) });
    await until(() => r.querySelector(".actions [aria-label=More]"));
    const radios = [...r.querySelectorAll<HTMLElement>(".actions [role=menuitemradio]")];
    expect(radios.map((x) => [x.textContent, x.getAttribute("aria-checked")])).toEqual([
      ["Adults", "false"],
      ["Everyone", "true"],
      ["Kids", "false"],
    ]);
    radios[2].click();
    await until(() => calls.some((c) => c.key === `PUT /items/${uid(40)}/audience`));
    expect(calls.find((c) => c.key === `PUT /items/${uid(40)}/audience`)!.body).toEqual({
      audience: "kids",
    });

    document.body.replaceChildren();
    calls.length = 0;
    const kid = root();
    await boot(kid, { fetch: fetch(2) });
    await until(() => kid.querySelector(".actions [aria-label=More]"));
    expect(kid.querySelector(".actions [role=menuitemradio]")).toBeNull();
    expect(calls.some((c) => c.key === `GET /youtube/channels/${uid(40)}`)).toBe(false);
  });

  it("shows the video, its file facts and more from the channel", async () => {
    await at(`#/video/${uid(60)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        [`GET /youtube/videos/${uid(60)}`]: video(60, "The dishwasher video", {
          overview: "Your dishwasher is better than you think.",
          height: 1080,
          sourceUrl: "https://www.youtube.com/watch?v=abc",
        }),
        "GET /youtube/videos": page([
          video(60, "The dishwasher video"),
          video(61, "How CRTs actually work"),
        ]),
        "GET /media-files": page([
          {
            id: uid(1),
            itemId: uid(60),
            path: "/y/a.mkv",
            sizeBytes: 1e9,
            container: "matroska",
            bitrate: 4e6,
            tracks: [
              { id: uid(1), kind: "video", index: 0, codec: "av1", width: 1920, height: 1080 },
              { id: uid(2), kind: "subtitle", index: 1, codec: "srt", language: "eng" },
            ],
            chapters: [{ id: uid(1), position: 0, startMs: 0, endMs: 1, title: "a" }],
          },
        ]),
        [`POST /items/${uid(60)}/playability`]: { verdict: "direct_play", negotiated: {} },
        [`GET /youtube/videos/${uid(60)}/related`]: {
          next: video(61, "How CRTs actually work"),
          previous: video(59, "Toasters"),
        },
      }),
    });
    await until(() => r.querySelector("[aria-label^='More from'] a"));
    expect(
      ["Next video", "Previous video"].map((n) =>
        r.querySelector(`section[aria-label='${n}'] a`)!.getAttribute("href"),
      ),
    ).toEqual([`#/video/${uid(61)}`, `#/video/${uid(59)}`]);
    expect(r.querySelector(".back")!.getAttribute("href")).toBe(`#/channel/${uid(40)}`);
    expect(r.querySelector("h1")!.textContent).toBe("The dishwasher video");
    expect(r.querySelector(".tag")).toBeNull();
    expect(r.querySelector(".fmt")!.textContent).toBe("1080pEnglish");
    expect(r.querySelector(".meta a")!.getAttribute("href")).toBe(`#/channel/${uid(40)}`);
    expect(r.querySelector(".synopsis")!.textContent).toContain("better than you think");
    expect(r.querySelector("[aria-label^='More from'] a")!.textContent).toContain(
      "How CRTs actually work",
    );
    expect(r.querySelectorAll("[aria-label^='More from'] a").length).toBe(1);
    await until(() => r.querySelector(".kv .ok"));
    const kv = r.querySelector(".kv")!.textContent!;
    expect(kv).toContain("Chapters1");
    expect(kv).toContain("SubtitlesEnglish");
    expect(kv).toContain("Open on YouTube");
    const labels = [...r.querySelectorAll(".actions .btn")].map(
      (b) => b.textContent || b.getAttribute("aria-label"),
    );
    expect(labels).toEqual(["Play", "Mark as watched", "Favorite", "More", "Watch together"]);
  });

  it("links the source only when its address is http or https", async () => {
    await at(`#/video/${uid(60)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        [`GET /youtube/videos/${uid(60)}`]: video(60, "The dishwasher video", {
          sourceUrl: "javascript:alert(1)",
        }),
        "GET /media-files": page([]),
      }),
    });
    await until(() => r.querySelector(".kv"));
    expect(r.querySelector(".kv")!.textContent).not.toContain("Open on YouTube");
    expect(r.querySelector("a[href^='javascript']")).toBeNull();
  });

  it("resumes a started video and marks it watched through the item's watch state", async () => {
    await at(`#/video/${uid(60)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        [`GET /youtube/videos/${uid(60)}`]: video(60, "The dishwasher video", {
          positionMs: 600000,
        }),
        "GET /media-files": page([]),
        [`PUT /profiles/${uid(1)}/watch-state/${uid(60)}`]: {
          itemId: uid(60),
          positionMs: 0,
          watched: true,
        },
      }),
    });
    await until(() => r.querySelector(".actions"));
    expect(r.querySelector(".actions .btn.p")!.textContent).toBe("Resume");
    r.querySelector<HTMLElement>(".actions [aria-label='Mark as watched']")!.click();
    await until(() =>
      calls.some((c) => c.key === `PUT /profiles/${uid(1)}/watch-state/${uid(60)}`),
    );
  });

  it("starts a started video over, with no audio choice in More", async () => {
    await at(`#/video/${uid(60)}`);
    const r = root();
    const track = (n: number, language: string) => ({
      id: uid(n),
      kind: "audio",
      index: n,
      codec: "aac",
      language,
    });
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        [`GET /youtube/videos/${uid(60)}`]: video(60, "The dishwasher video", {
          positionMs: 600000,
        }),
        "GET /media-files": page([
          {
            id: uid(1),
            itemId: uid(60),
            path: "/y/a.mkv",
            sizeBytes: 1e9,
            container: "matroska",
            bitrate: 4e6,
            tracks: [track(2, "eng"), track(3, "spa")],
            chapters: [],
          },
        ]),
      }),
    });
    await until(() => r.querySelector(".actions [role=menu][aria-label=More] a"));
    const menu = r.querySelector(".actions [role=menu][aria-label=More]")!;
    expect(rowsOf(menu)).toEqual([
      "Start over",
      "Dismiss",
      "Watch together",
      "---",
      "Go to channel",
      "Add to playlist",
      "Add to station",
      "---",
      "For",
      "Adults",
      "Everyone",
      "Kids",
    ]);
    expect(menu.textContent).not.toContain("Audio");
    const start = [...menu.querySelectorAll("a")].find((a) => a.textContent === "Start over")!;
    expect(start.getAttribute("href")).toBe(`#/play/${uid(60)}?pos=0`);
    expect(r.querySelector(".actions .btn.p")!.getAttribute("href")).toBe(`#/play/${uid(60)}`);
  });

  it("dismisses a started video beside its watched mark", async () => {
    await at(`#/video/${uid(60)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        [`GET /youtube/videos/${uid(60)}`]: video(60, "The dishwasher video", {
          positionMs: 600000,
        }),
        "GET /media-files": page([]),
        [`DELETE /profiles/${uid(1)}/watch-state/${uid(60)}/position`]: none,
      }),
    });
    await until(() => r.querySelector(".actions"));
    const row = [...r.querySelectorAll(".actions > :not(.icons), .actions > .icons > *")];
    expect(
      row.map((b) =>
        b.classList.contains("dropwrap") ? "More" : b.getAttribute("aria-label") || b.textContent,
      ),
    ).toEqual(["Resume", "Mark as watched", "Favorite", "More"]);
    expect(
      [...r.querySelectorAll(".actions [role=menu] [role=menuitem]")].map((b) => b.textContent),
    ).toEqual([
      "Start over",
      "Dismiss",
      "Watch together",
      "Go to channel",
      "Add to playlist",
      "Add to station",
    ]);
    [...r.querySelectorAll("button")].find((b) => b.textContent === "Dismiss")!.click();
    await until(() =>
      calls.some((c) => c.key === `DELETE /profiles/${uid(1)}/watch-state/${uid(60)}/position`),
    );
  });
});

describe("Home and kids", () => {
  const a = {
    id: uid(1),
    libraryId: uid(1),
    kind: "movie",
    parsedTitle: "A",
    addedAt: ts,
    createdAt: ts,
    modifiedAt: ts,
  };
  /** Home answering rows, each a kind and its entries. */
  const homeOf = (rows: [string, unknown[]][]) => ({
    ...base(),
    [`GET /profiles/${uid(1)}/home`]: {
      rows: rows.map(([kind, entries]) => ({ kind, entries })),
    },
  });

  it("shows New from your channels, without a See all", async () => {
    await at("#/");
    const r = root();
    await boot(r, {
      fetch: mockFetch(
        homeOf([
          ["recently_added", [{ item: a }]],
          ["new_videos", [{ video: video(60, "The dishwasher video") }]],
        ]),
      ),
    });
    await until(() => r.querySelector("[aria-label='New from your channels'] a.vid"));
    expect(r.querySelector("[aria-label='New from your channels'] .rowhead a")).toBeNull();
    expect(calls.some((c) => c.key === "GET /youtube/videos")).toBe(false);
  });

  it("counts a watched item played partway as in progress", () => {
    expect(
      inProgress({ itemId: uid(1), watched: true, positionMs: 60000, playCount: 1, changedAt: ts }),
    ).toBe(true);
    expect(
      inProgress({ itemId: uid(1), watched: true, positionMs: 0, playCount: 1, changedAt: ts }),
    ).toBe(false);
  });

  it("continues videos and movies together, in the server's order", async () => {
    await at("#/");
    const r = root();
    const state = {
      itemId: uid(1),
      watched: true,
      positionMs: 600000,
      playCount: 1,
      changedAt: ts,
    };
    await boot(r, {
      fetch: mockFetch(
        homeOf([
          [
            "continue_watching",
            [
              { video: video(61, "The clock video", { positionMs: 60000 }) },
              { item: a, watchState: state },
            ],
          ],
        ]),
      ),
    });
    const hero = "[aria-label='Pick up where you left off']";
    await until(() => r.querySelector(`${hero} .also`));
    expect(r.querySelector(`${hero} h1`)!.textContent).toBe("The clock video");
    expect(r.querySelector(`${hero} .btn.p`)!.getAttribute("href")).toBe(`#/play/${uid(61)}`);
    expect(r.querySelector(`${hero} .btn.g`)!.getAttribute("href")).toBe(`#/video/${uid(61)}`);
    expect(r.querySelector(`${hero} .also b`)!.textContent).toBe("A");
  });

  it("has no hero with nothing in progress: Home starts with its next row", async () => {
    await at("#/");
    const r = root();
    await boot(r, {
      fetch: mockFetch(
        homeOf([
          ["recently_added", [{ item: a }]],
          ["new_videos", [{ video: video(60, "The dishwasher video") }]],
        ]),
      ),
    });
    await until(() => r.querySelector("[aria-label='Recently added']"));
    expect(r.querySelector(".hero")).toBeNull();
    expect(r.querySelector("main > section")!.getAttribute("aria-label")).toBe("Recently added");
    expect(r.querySelector("[aria-label='New from your channels']")).not.toBeNull();
  });

  it("fills the hero with the one thing in progress, with no side list", async () => {
    await at("#/");
    const r = root();
    const state = {
      itemId: uid(1),
      watched: false,
      positionMs: 600000,
      playCount: 0,
      changedAt: ts,
    };
    await boot(r, {
      fetch: mockFetch(homeOf([["continue_watching", [{ item: a, watchState: state }]]])),
    });
    await until(() => r.querySelector(".hero"));
    expect(r.querySelector(".hero h1")!.textContent).toBe("A");
    expect(r.querySelector(".hero .kicker")!.textContent).toBe("Continue watching");
    expect(r.querySelector(".hero .also")).toBeNull();
  });

  it("gives a kid YouTube, as the server filters it", async () => {
    await at("#/youtube");
    const r = root();
    await boot(r, { fetch: mockFetch(base(2)) });
    await until(() => r.querySelector(".poster.vid"));
    expect([...r.querySelectorAll("header nav a")].map((a) => a.textContent)).toEqual([
      "Home",
      "TV",
      "Movies",
      "Music",
      "YouTube",
      "Stations",
    ]);
  });
});

describe("Movies views and filters", () => {
  it("lists the views as tabs under a hidden title, then the filters on the line below", async () => {
    await at("#/movies");
    const r = root();
    await boot(r, { fetch: mockFetch(base()) });
    await until(() => r.querySelector(".ctl"));
    expect(r.querySelector(".titlerow > h1.hidden + nav.vt")).not.toBeNull();
    expect(r.querySelector(".titlerow + .ctl")).not.toBeNull();
    expect([...r.querySelectorAll(".vt a")].map((c) => c.textContent)).toEqual([
      "Movies",
      "Collections",
      "Playlists",
      "Stations",
    ]);
    expect(r.querySelector(".vt [aria-current=page]")!.textContent).toBe("Movies");
    expect(tags(r).map((c) => c.textContent)).toEqual(["Unwatched", "In progress", "Favorites"]);
  });
});
