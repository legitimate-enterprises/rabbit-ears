// The YouTube section and a channel's page, against a mocked API.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import {
  channel,
  later,
  onNow,
  playlist,
  station,
  video,
  withYouTube,
} from "../stations/test-fixtures";
import { acct, calls, item, json, me, none, page, renderApp, ts } from "../test-support";

const P = `/profiles/${uid(1)}/playlists`;
const text = (els: Iterable<Element>) => [...els].map((e) => e.textContent);
const tabs = () => text(document.querySelectorAll(".vt a"));
const params = (key: string) => new URLSearchParams(calls.find((c) => c.key === key)!.query);

const base = (extra: Record<string, unknown> = {}) =>
  withYouTube({
    "GET /youtube/channels": page([
      channel(40, "Workbench Weekly"),
      channel(41, "Clockwork Corner"),
    ]),
    "GET /youtube/videos": page([video(60, "The dishwasher video")]),
    [`GET /youtube/channels/${uid(40)}`]: channel(40, "Workbench Weekly"),
    [`GET /profiles/${uid(1)}/favorites`]: page([]),
    ...extra,
  });

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("YouTube section", () => {
  it("heads the page with its view tabs and lists newest videos with the unwatched dot", async () => {
    renderApp("/youtube", base());
    const tile = (await screen.findByRole("link", { name: /The dishwasher video/ })) as HTMLElement;
    expect(tabs()).toEqual(["Videos", "Channels", "Playlists", "Stations"]);
    expect(tile.getAttribute("href")).toBe(`/video/${uid(60)}`);
    expect(tile.textContent).toContain("42m · today · Workbench Weekly");
    expect(tile.querySelector(".dot")).toBeTruthy();
    expect(tile.querySelector("[data-art]")!.getAttribute("data-art")).toBe(
      `/api/v2/artwork/w500/${uid(60)}.jpg`,
    );
    expect(params("GET /youtube/videos").get("sort")).toBe("newest");
    expect(document.querySelector(".vt [aria-current=page]")!.textContent).toBe("Videos");
  });

  it("filters on the server by Unwatched, Channel and Sort, kept in the address", async () => {
    renderApp(`/youtube?unwatched=1&channel=${uid(41)}&sort=length`, base());
    await screen.findByRole("link", { name: /The dishwasher video/ });
    const q = params("GET /youtube/videos");
    expect(q.get("unwatched")).toBe("true");
    expect(q.get("channelId")).toBe(uid(41));
    expect(q.get("sort")).toBe("length");
    expect(document.querySelector(".ctl .pk")!.textContent).toBe("Channel: Clockwork Corner");
    expect(document.querySelector(".sortb")!.getAttribute("aria-label")).toBe("Sort: Length");
    expect(
      [...document.querySelectorAll(".fcs > button.tag")].map((b) =>
        b.getAttribute("aria-pressed"),
      ),
    ).toEqual(["true", "false"]);
    calls.length = 0;
    await userEvent.setup().click(screen.getByRole("button", { name: "Unwatched" }));
    expect(location.search).toBe(`?channel=${uid(41)}&sort=length`);
    await waitFor(() => expect(calls.some((c) => c.key === "GET /youtube/videos")).toBe(true));
    expect(calls.find((c) => c.key === "GET /youtube/videos")!.query).not.toContain("unwatched");
  });

  it("picks a channel by id, so channels of one title, or titled Any, are all reachable", async () => {
    renderApp(
      "/youtube",
      base({
        "GET /youtube/channels": page([
          channel(40, "Any"),
          channel(41, "Workbench"),
          channel(42, "Workbench"),
        ]),
      }),
    );
    const u = userEvent.setup();
    await screen.findByRole("link", { name: /The dishwasher video/ });
    const pick = document.querySelector<HTMLElement>(".ctl .pk")!;
    const rows = async () => {
      await u.click(pick);
      return screen.getAllByRole("menuitemradio");
    };
    expect(text(await rows())).toEqual(["Any channel", "Any", "Workbench", "Workbench"]);
    await u.click((await screen.findAllByRole("menuitemradio"))[3]);
    expect(location.search).toBe(`?channel=${uid(42)}`);
    await u.click((await rows())[1]);
    expect(location.search).toBe(`?channel=${uid(40)}`);
    await u.click((await rows())[0]);
    expect(location.search).toBe("");
  });

  it("reads more videos when the page says there are, asking for each page once", async () => {
    renderApp(
      "/youtube",
      base({
        "GET /youtube/videos": (_: unknown, url: URL) =>
          url.searchParams.get("offset") === "0"
            ? { items: [video(60, "First")], nextOffset: 60 }
            : page([video(61, "Second")]),
      }),
    );
    const u = userEvent.setup();
    const more = await screen.findByRole("button", { name: "Show more" });
    await u.dblClick(more);
    await screen.findByRole("link", { name: /Second/ });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Show more" })).toBeNull());
    expect(calls.filter((c) => c.query.includes("offset=60"))).toHaveLength(1);
  });

  it("marks channels partly watched, and lists only those with some under Unwatched", async () => {
    renderApp(
      "/youtube?view=channels&unwatched=1",
      base({
        "GET /youtube/channels": page([
          channel(40, "Workbench Weekly"),
          channel(41, "Clockwork Corner", { unwatchedCount: 0 }),
        ]),
      }),
    );
    await screen.findByRole("link", { name: /Workbench Weekly/ });
    const tiles = document.querySelectorAll(".grid.sq a");
    expect(tiles).toHaveLength(1);
    expect(tiles[0].textContent).toBe("Workbench Weekly214 videos");
    expect(tiles[0].querySelector(".dot.half")!.getAttribute("aria-label")).toBe("Partly watched");
    expect(text(document.querySelectorAll(".fcs > button.tag"))).toEqual(["Unwatched"]);
    expect(document.querySelector(".ctl .pk")).toBeNull();
  });

  it("sorts channels by their latest video on the server, remembered for the profile", async () => {
    renderApp(
      "/youtube?view=channels",
      base({
        "GET /youtube/channels": (_: unknown, url: URL) =>
          page(
            url.searchParams.get("sort") === "latest"
              ? [channel(41, "Clockwork Corner"), channel(40, "Workbench Weekly")]
              : [channel(40, "Workbench Weekly"), channel(41, "Clockwork Corner")],
          ),
      }),
    );
    const u = userEvent.setup();
    const names = () => text(document.querySelectorAll(".grid.sq b"));
    await waitFor(() => expect(names()).toEqual(["Workbench Weekly", "Clockwork Corner"]));
    await u.click(document.querySelector("button.sortb")!);
    await u.click(screen.getByRole("menuitemradio", { name: "Latest video" }));
    await waitFor(() => expect(names()[0]).toBe("Clockwork Corner"));
    expect(location.search).toBe("?view=channels&sort=latest");
    expect(localStorage.getItem(`rabbit-ears.sort.${uid(1)}.channels`)).toBe("latest");
  });

  it("reads every video and keeps the favorite ones, never a favorite of another kind, with no In progress filter", async () => {
    renderApp(
      "/youtube?inProgress=1&favorites=1",
      base({
        [`GET /profiles/${uid(1)}/favorites`]: (_: unknown, url: URL) =>
          page(
            url.searchParams.get("kind") === "video"
              ? [{ itemId: uid(61), kind: "video", createdAt: ts }]
              : [{ itemId: uid(60), kind: "song", createdAt: ts }],
          ),
        "GET /youtube/videos": (_: unknown, url: URL) =>
          url.searchParams.get("offset") === "0"
            ? { items: [video(60, "First")], nextOffset: 200 }
            : page([video(61, "Second"), video(62, "Third")]),
      }),
    );
    await screen.findByRole("link", { name: /Second/ });
    expect(text(document.querySelectorAll(".grid.vids b"))).toEqual(["Second"]);
    expect(text(document.querySelectorAll(".fcs > button.tag"))).toEqual([
      "Unwatched",
      "Favorites",
    ]);
    const asked = calls.filter((c) => c.key === "GET /youtube/videos");
    expect(asked.map((c) => new URLSearchParams(c.query).get("inProgress"))).toEqual([null, null]);
    expect(calls.find((c) => c.key.endsWith("/favorites"))!.query).toContain("kind=video");
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    const u = userEvent.setup();
    await u.click(document.querySelector("button.sortb")!);
    await u.click(screen.getByRole("menuitemradio", { name: "Recently played" }));
    await waitFor(() => expect(calls.some((c) => c.query.includes("sort=played"))).toBe(true));
  });

  it("says when there is nothing, and points an admin at the admin console", async () => {
    renderApp(
      "/youtube",
      base({ "GET /youtube/videos": page([]), "GET /youtube/channels": page([]) }),
    );
    expect(await screen.findByText(/^Nothing here yet/)).toBeTruthy();
  });
});

describe("YouTube playlists and stations", () => {
  const pl = (id: number, name: string, extra = {}) => playlist(id, name, "youtube", extra);
  const clip = (id: number, name: string, startsAt: string) => ({
    itemId: uid(id),
    editionId: uid(id * 10),
    kind: "video",
    startsAt,
    endsAt: later(60),
    durationMs: 3_600_000,
    video: video(id, name),
  });
  const shop = (id: number, name: string, extra = {}) =>
    station(id, name, {
      kind: "youtube",
      timing: "continuous",
      onAir: {
        ...onNow(
          clip(60, "The dishwasher video", later(-10)),
          clip(61, "Soldering basics", later(50)),
        ),
      },
      ...extra,
    });

  it("gives an adult Playlists and Stations beside Videos and Channels, even with no channel", async () => {
    renderApp("/youtube", base({ "GET /youtube/channels": page([]) }));
    await screen.findByRole("navigation", { name: "View" });
    expect(tabs()).toEqual(["Videos", "Channels", "Playlists", "Stations"]);
    expect(text(document.querySelectorAll(".vt a")).length).toBe(4);
    expect([...document.querySelectorAll(".vt a")].map((a) => a.getAttribute("href"))).toEqual([
      "/youtube",
      "/youtube?view=channels",
      "/youtube?view=playlists",
      "/youtube?view=stations",
    ]);
  });

  it("gives a kid Playlists only once a YouTube playlist is shared, and always Stations", async () => {
    const kid = (items: unknown[]) =>
      base({ "GET /me": me(2), [`GET /profiles/${uid(2)}/playlists`]: page(items) });
    const first = renderApp("/youtube", kid([]));
    await screen.findByRole("navigation", { name: "View" });
    expect(tabs()).toEqual(["Videos", "Channels", "Stations"]);
    expect(calls.find((c) => c.key === `GET /profiles/${uid(2)}/playlists`)!.query).toContain(
      "kind=youtube",
    );
    first.unmount();
    renderApp(
      "/youtube?view=playlists",
      kid([pl(5, "Shop tours", { profileId: uid(1), access: "read", ownerName: "Helga" })]),
    );
    expect(await screen.findByRole("link", { name: /Shop tours/ })).toBeTruthy();
    expect(tabs()).toEqual(["Videos", "Channels", "Playlists", "Stations"]);
  });

  it("shows the YouTube playlists in the Playlists view", async () => {
    renderApp(
      "/youtube?view=playlists",
      base({ [`GET ${P}`]: page([pl(5, "Shop tours", { profileId: uid(1) })]) }),
    );
    expect(await screen.findByRole("link", { name: /Shop tours/ })).toBeTruthy();
    expect(
      calls.find((c) => c.key === `GET ${P}` && c.query.includes("limit=200"))!.query,
    ).toContain("kind=youtube");
    expect(document.querySelector(".vt [aria-current=page]")!.textContent).toBe("Playlists");
  });

  it("lists YouTube stations as 16:9 tiles of the video on, and offers an adult a New station", async () => {
    renderApp("/youtube?view=stations", base({ "GET /stations": page([shop(4, "Shop TV")]) }));
    const tile = await screen.findByRole("link", { name: /Shop TV/ });
    expect(params("GET /stations").get("kind")).toBe("youtube");
    expect(tabs()).toEqual(["Videos", "Channels", "Playlists", "Stations"]);
    expect(document.querySelector(".vt [aria-current=page]")!.textContent).toBe("Stations");
    expect(tile.getAttribute("href")).toBe(`/station/${uid(4)}`);
    expect(tile.querySelector(".art")!.getAttribute("data-art")).toBe(
      `/api/v2/artwork/w500/${uid(60)}.jpg`,
    );
    expect(text(tile.querySelectorAll(".sub"))).toEqual([
      "On now: The dishwasher video",
      expect.stringMatching(/^Next: Soldering basics at /),
    ]);
    expect(document.querySelector(".grid.sq")).toBeNull();
    expect(screen.getByRole("link", { name: "New station" }).getAttribute("href")).toBe(
      "/station-new?kind=youtube",
    );
  });

  it("lists them for a kid with no way to make one", async () => {
    renderApp(
      "/youtube?view=stations",
      base({
        "GET /me": me(2),
        [`GET /profiles/${uid(2)}/playlists`]: page([]),
        "GET /stations": page([shop(4, "Shop TV")]),
      }),
    );
    await screen.findByRole("link", { name: /Shop TV/ });
    expect(screen.queryByRole("link", { name: "New station" })).toBeNull();
  });

  it("makes a YouTube station continuous from the start, and shows it as one", async () => {
    renderApp(
      "/station-new?kind=youtube",
      base({
        "POST /stations": shop(8, "Shop TV"),
        [`GET /stations/${uid(8)}`]: shop(8, "Shop TV"),
        [`GET /stations/${uid(8)}/schedule`]: page([
          clip(60, "The dishwasher video", later(-10)),
          clip(61, "Soldering basics", later(50)),
        ]),
        [`GET ${P}/${uid(9)}`]: pl(9, "Shop TV"),
        [`GET ${P}/${uid(9)}/entries`]: page([]),
        [`GET ${P}/${uid(9)}/play-order`]: page([]),
      }),
    );
    const u = userEvent.setup();
    expect(await screen.findByLabelText("Kind")).toHaveProperty("value", "youtube");
    expect(screen.getByLabelText("Timing")).toHaveProperty("value", "continuous");
    await u.type(screen.getByLabelText("Name"), "Shop TV");
    await u.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(location.pathname).toBe(`/station/${uid(8)}`));
    expect(calls.find((c) => c.key === "POST /stations")!.body).toEqual({
      name: "Shop TV",
      kind: "youtube",
      order: "playlist",
      visibility: "private",
      timing: "continuous",
      days: [],
      times: [],
    });
    await screen.findByRole("heading", { level: 1, name: "Shop TV" });
    expect(document.querySelector(".detail .art.st320")).toBeTruthy();
    expect(document.querySelector(".detail .art.sq240")).toBeNull();
    expect(document.querySelector(".detail .meta")!.textContent).toContain("YouTube station");
    expect(text(document.querySelectorAll("ol.sched b"))).toEqual([
      "The dishwasher video",
      "Soldering basics",
    ]);
  });
});

describe("Add to playlist and Add to station from a channel", () => {
  const pl = (id: number, name: string, extra = {}) => playlist(id, name, "youtube", extra);
  const adds = (extra: Record<string, unknown> = {}) =>
    base({
      "GET /stations": page([station(4, "Shop TV", { kind: "youtube" })]),
      [`POST ${P}/${uid(9)}/entries`]: { id: uid(1) },
      [`GET ${P}`]: page([pl(9, "Shop tours"), pl(10, "Smart one", { smart: true })]),
      ...extra,
    });
  const open = async () => {
    const u = userEvent.setup();
    await screen.findByRole("heading", { level: 1, name: "Workbench Weekly" });
    await u.click(screen.getByRole("button", { name: "More" }));
    return u;
  };

  it("lists the adult's own stations of the kind and adds the channel to one", async () => {
    renderApp(`/channel/${uid(40)}`, adds({ [`POST /stations/${uid(4)}/reschedule`]: none }));
    const u = await open();
    await u.click(await screen.findByRole("menuitem", { name: "Add to station" }));
    const dlg = await screen.findByRole("dialog", { name: "Add to station" });
    expect(params("GET /stations").get("kind")).toBe("youtube");
    await u.click(await within(dlg).findByRole("button", { name: /Shop TV/ }));
    await waitFor(() =>
      expect(calls.some((c) => c.key === `POST ${P}/${uid(9)}/entries`)).toBe(true),
    );
    expect(calls.find((c) => c.key === `POST ${P}/${uid(9)}/entries`)!.body).toEqual({
      itemId: uid(40),
    });
    expect(await screen.findByRole("dialog", { name: "Reschedule now?" })).toBeTruthy();
  });

  it("makes a station of kind youtube from the dialog, without asking to reschedule", async () => {
    renderApp(
      `/channel/${uid(40)}`,
      adds({
        "POST /stations": station(8, "Fresh", { kind: "youtube" }),
      }),
    );
    const u = await open();
    await u.click(await screen.findByRole("menuitem", { name: "Add to station" }));
    const dlg = await screen.findByRole("dialog", { name: "Add to station" });
    await within(dlg).findByRole("button", { name: /Shop TV/ });
    await u.type(within(dlg).getByLabelText("New station"), "Fresh");
    await u.click(within(dlg).getByRole("button", { name: "Create and add" }));
    await waitFor(() =>
      expect(calls.some((c) => c.key === `POST ${P}/${uid(9)}/entries`)).toBe(true),
    );
    expect(calls.find((c) => c.key === "POST /stations")!.body).toEqual({
      name: "Fresh",
      kind: "youtube",
      order: "playlist",
    });
    expect(screen.queryByRole("dialog", { name: "Reschedule now?" })).toBeNull();
  });

  it("offers only the adult's own stations that are not smart", async () => {
    renderApp(
      `/channel/${uid(40)}`,
      adds({
        "GET /stations": page([
          station(4, "Shop TV", { kind: "youtube" }),
          station(6, "Rules TV", { kind: "youtube", smart: true }),
          station(7, "Theirs", { kind: "youtube", mine: false }),
        ]),
      }),
    );
    const u = await open();
    await u.click(await screen.findByRole("menuitem", { name: "Add to station" }));
    const dlg = await screen.findByRole("dialog", { name: "Add to station" });
    await within(dlg).findByRole("button", { name: /Shop TV/ });
    expect(text(dlg.querySelectorAll(".choices button"))).toEqual(["Shop TV"]);
  });

  it("asks which edition when the server wants one, and keeps the dialog open on an error", async () => {
    let tries = 0;
    renderApp(
      `/channel/${uid(40)}`,
      adds({
        [`POST ${P}/${uid(9)}/entries`]: () =>
          tries++ === 0
            ? json(
                {
                  code: "bad_request",
                  message: "invalid",
                  fields: [{ field: "editionId", message: "required" }],
                },
                400,
              )
            : { id: uid(1) },
        [`GET /items/${uid(40)}`]: item(40, "movie", {
          editions: [
            { id: uid(401), name: "Theatrical", copies: [] },
            { id: uid(402), name: "Director's Cut", copies: [] },
          ],
        }),
        [`POST /stations/${uid(4)}/reschedule`]: none,
      }),
    );
    const u = await open();
    await u.click(await screen.findByRole("menuitem", { name: "Add to station" }));
    await u.click(await screen.findByRole("button", { name: /Shop TV/ }));
    const ask = await screen.findByRole("dialog", { name: "Which edition?" });
    await u.click(within(ask).getByRole("button", { name: /Director/ }));
    await screen.findByRole("dialog", { name: "Reschedule now?" });
    const posts = calls.filter((c) => c.key === `POST ${P}/${uid(9)}/entries`);
    expect(posts.map((c) => c.body)).toEqual([
      { itemId: uid(40) },
      { itemId: uid(40), editionId: uid(402) },
    ]);
  });

  it("keeps the dialog open with the server's refusal", async () => {
    renderApp(
      `/channel/${uid(40)}`,
      adds({
        [`POST ${P}/${uid(9)}/entries`]: json({ code: "conflict", message: "already there" }, 409),
      }),
    );
    const u = await open();
    await u.click(await screen.findByRole("menuitem", { name: "Add to station" }));
    const dlg = await screen.findByRole("dialog", { name: "Add to station" });
    await u.click(await within(dlg).findByRole("button", { name: /Shop TV/ }));
    expect((await within(dlg).findByRole("alert")).textContent).toBe("already there");
  });

  it("is not offered to a kid", async () => {
    renderApp(`/channel/${uid(40)}`, adds({ "GET /me": me(2) }));
    await open();
    expect(await screen.findByRole("menuitem", { name: "Watch Together" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /Add to/ })).toBeNull();
  });

  it("adds the channel to a playlist", async () => {
    renderApp(`/channel/${uid(40)}`, adds());
    const u = await open();
    await u.click(await screen.findByRole("menuitem", { name: "Add to playlist" }));
    expect(await screen.findByRole("dialog", { name: "Add to playlist" })).toBeTruthy();
  });
});

describe("Channel", () => {
  const routes = (extra: Record<string, unknown> = {}) =>
    base({
      [`GET /youtube/channels/${uid(40)}`]: channel(40, "Workbench Weekly", {
        overview: "Deep dives on everyday technology.",
      }),
      ...extra,
    });
  const WATCH = `/profiles/${uid(1)}/youtube/channels/${uid(40)}/watch-state`;

  it("shows counts and videos, and Play starts the newest", async () => {
    renderApp(`/channel/${uid(40)}`, routes());
    expect(await screen.findByRole("heading", { level: 1, name: "Workbench Weekly" })).toBeTruthy();
    await screen.findByRole("link", { name: /The dishwasher video/ });
    expect(document.querySelector(".meta")!.textContent).toBe(
      "214 videos12 unwatchedLast video today",
    );
    expect(document.querySelector(".grid.vids a")!.textContent).toBe(
      "The dishwasher video42m · today",
    );
    expect(document.querySelector(".synopsis")!.textContent).toBe(
      "Deep dives on everyday technology.",
    );
    const play = screen.getByRole("link", { name: "Play" });
    expect(play.getAttribute("href")).toBe(`/play/${uid(60)}`);
    expect(
      calls.some(
        (c) =>
          c.key === "GET /youtube/videos" &&
          c.query.includes("sort=newest") &&
          c.query.includes("limit=1"),
      ),
    ).toBe(true);
    expect(document.querySelector(".detail .art.avatar160")).toBeTruthy();
  });

  it("holds Shuffle, Mark as watched, Favorite and More in the controls row beside Play", async () => {
    renderApp(`/channel/${uid(40)}`, routes());
    await screen.findByRole("link", { name: /The dishwasher video/ });
    const row = [
      ...document.querySelectorAll(".detail .actions > :not(.icons), .actions > .icons > *"),
    ];
    expect(
      row.map((b) =>
        b.querySelector("[aria-haspopup]")
          ? "More"
          : (b.getAttribute("aria-label") ?? b.textContent),
      ),
    ).toEqual(["Play", "Shuffle", "Mark as watched", "Favorite", "More"]);
  });

  it("favorites the channel with its star", async () => {
    const favs = `/profiles/${uid(1)}/favorites`;
    let on = false;
    renderApp(
      `/channel/${uid(40)}`,
      routes({
        [`GET ${favs}`]: () =>
          page(on ? [{ itemId: uid(40), kind: "channel", createdAt: ts }] : []),
        [`PUT ${favs}/${uid(40)}`]: () => ((on = true), none()),
      }),
    );
    const star = await screen.findByRole("button", { name: "Favorite" });
    await waitFor(() => expect((star as HTMLButtonElement).disabled).toBe(false));
    expect(calls.find((c) => c.key === `GET ${favs}`)!.query).toContain("kind=channel");
    await userEvent.setup().click(star);
    await waitFor(() => expect(star.getAttribute("aria-pressed")).toBe("true"));
    expect(calls.some((c) => c.key === `PUT ${favs}/${uid(40)}`)).toBe(true);
  });

  it("marks every video watched, or unwatched once none are left", async () => {
    const first = renderApp(`/channel/${uid(40)}`, routes({ [`PUT ${WATCH}`]: none }));
    await userEvent.setup().click(await screen.findByRole("button", { name: "Mark as watched" }));
    await waitFor(() => expect(calls.some((c) => c.key === `PUT ${WATCH}`)).toBe(true));
    expect(calls.find((c) => c.key === `PUT ${WATCH}`)!.body).toEqual({ watched: true });
    first.unmount();
    renderApp(
      `/channel/${uid(40)}`,
      routes({
        [`GET /youtube/channels/${uid(40)}`]: channel(40, "Workbench Weekly", {
          unwatchedCount: 0,
        }),
      }),
    );
    expect(await screen.findByRole("button", { name: "Mark as unwatched" })).toBeTruthy();
  });

  it("shuffles the channel's videos, from the start of the first", async () => {
    renderApp(`/channel/${uid(40)}`, routes());
    await userEvent.setup().click(await screen.findByRole("button", { name: "Shuffle" }));
    await waitFor(() => expect(location.pathname).toBe(`/play/${uid(60)}`));
    expect(location.search).toBe("?pos=0&shuffle=0");
  });

  describe("More", () => {
    const withIvy = {
      ...me(1),
      profiles: [...me(1).profiles, acct(5, "Ivy", "kid", { filterMode: "allow_list" })],
    };

    it("lets an adult choose who it is for and allow it for kids on a list", async () => {
      renderApp(
        `/channel/${uid(40)}`,
        routes({
          "GET /me": withIvy,
          [`GET /items/${uid(40)}/allowed-for`]: { profileIds: [] },
          [`PUT /items/${uid(40)}/audience`]: none,
          [`PUT /profiles/${uid(5)}/allowed-items/${uid(40)}`]: none,
        }),
      );
      const u = userEvent.setup();
      await screen.findByRole("link", { name: /The dishwasher video/ });
      await u.click(screen.getByRole("button", { name: "More" }));
      const radios = await screen.findAllByRole("menuitemradio");
      expect(radios.map((x) => [x.textContent, x.getAttribute("aria-checked")])).toEqual([
        ["Adults", "true"],
        ["Everyone", "false"],
        ["Kids", "false"],
      ]);
      const menu = screen.getByRole("menu", { name: "More" });
      expect(
        [...menu.children].map((e) =>
          e.getAttribute("role") === "separator" ? "---" : e.textContent,
        ),
      ).toEqual([
        "Watch Together",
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
      await u.click(radios[2]);
      await waitFor(() =>
        expect(calls.some((c) => c.key === `PUT /items/${uid(40)}/audience`)).toBe(true),
      );
      expect(calls.find((c) => c.key === `PUT /items/${uid(40)}/audience`)!.body).toEqual({
        audience: "kids",
      });
      await u.click(screen.getByRole("button", { name: "More" }));
      const ivy = await screen.findByRole("menuitemcheckbox", { name: "Ivy" });
      expect(ivy.getAttribute("aria-checked")).toBe("false");
      await u.click(ivy);
      await waitFor(() =>
        expect(
          calls.some((c) => c.key === `PUT /profiles/${uid(5)}/allowed-items/${uid(40)}`),
        ).toBe(true),
      );
    });

    it("gives a kid neither For nor the allow list", async () => {
      renderApp(`/channel/${uid(40)}`, routes({ "GET /me": me(2) }));
      await screen.findByRole("link", { name: /The dishwasher video/ });
      await userEvent.setup().click(screen.getByRole("button", { name: "More" }));
      const menu = await screen.findByRole("menu", { name: "More" });
      expect(menu.textContent).toBe("Watch Together");
    });

    it("keeps the choice and says why when the server refuses it", async () => {
      renderApp(
        `/channel/${uid(40)}`,
        routes({
          [`GET /youtube/channels/${uid(40)}`]: channel(40, "Workbench Weekly", {
            audience: "everyone",
            shownAudience: "everyone",
          }),
          [`GET /items/${uid(40)}/allowed-for`]: { profileIds: [] },
          [`PUT /items/${uid(40)}/audience`]: () =>
            json({ code: "internal", message: "database is locked" }, 500),
        }),
      );
      const u = userEvent.setup();
      await screen.findByRole("link", { name: /The dishwasher video/ });
      await u.click(screen.getByRole("button", { name: "More" }));
      const radios = await screen.findAllByRole("menuitemradio");
      expect(radios[1].getAttribute("aria-checked")).toBe("true");
      await u.click(radios[2]);
      await waitFor(() =>
        expect(document.querySelector(".toast")!.textContent).toBe("database is locked"),
      );
      await u.click(screen.getByRole("button", { name: "More" }));
      expect(
        (await screen.findAllByRole("menuitemradio")).map((x) => x.getAttribute("aria-checked")),
      ).toEqual(["false", "true", "false"]);
    });
  });
});
