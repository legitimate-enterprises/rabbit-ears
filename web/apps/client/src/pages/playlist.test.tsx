// A playlist's page: its entries, Play and where it resumes, the owner's menu, and what a kid or
// a profile it is shared with may do, against a mocked API.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, item, json, me, none, page, renderApp, shell, ts } from "../test-support";

const player = { play: vi.fn() };
vi.mock("../music-player", async (orig) => ({
  ...(await orig<typeof import("../music-player")>()),
  useMusicPlayer: () => player,
}));

const P = `/profiles/${uid(1)}`;
const L = uid(5);

const pl = (extra = {}) => ({
  id: L,
  profileId: uid(1),
  access: "owner",
  name: "Date night",
  kind: "movies",
  itemCount: 3,
  durationMs: 480_000,
  unwatchedCount: 3,
  createdAt: ts,
  modifiedAt: ts,
  ...extra,
});
const entry = (n: number, extra = {}): Record<string, unknown> => ({
  id: uid(10 + n),
  playlistId: L,
  position: n,
  itemId: uid(30 + n),
  kind: "movie",
  itemCount: 1,
  durationMs: 0,
  addedAt: ts,
  item: item(30 + n, "movie", { parsedTitle: ["Dune", "Messiah", "Heat"][n] }),
  ...extra,
});
const entries = [entry(0), entry(1), entry(2)];
const rows = (es = entries) =>
  es.map((e) => ({ entryId: e.id, itemId: e.itemId, kind: e.kind, item: e.item }));
const prog = (extra = {}) => ({
  playlistId: L,
  status: "next",
  index: 1,
  count: 3,
  itemId: uid(31),
  entryId: uid(11),
  startedAt: ts,
  changedAt: ts,
  ...extra,
});

const routes = (extra: Record<string, unknown> = {}, list = entries) => ({
  [`GET ${P}/playlists/${L}`]: pl(),
  [`GET ${P}/playlists/${L}/entries`]: page(list),
  [`GET ${P}/playlists/${L}/play-order`]: page(rows(list)),
  [`GET ${P}/watch-state`]: page([]),
  [`GET ${P}/favorites`]: page([]),
  "GET /watch-together": page([]),
  ...extra,
});

const open = (extra: Record<string, unknown> = {}, list = entries, as = me()) =>
  renderApp(`/playlist/${L}`, shell({ "GET /me": as, ...routes(extra, list) }));

const actions = async () => {
  await waitFor(() => expect(document.querySelector(".actions")).toBeTruthy());
  return within(document.querySelector<HTMLElement>(".actions")!);
};
const more = async (u: ReturnType<typeof userEvent.setup>) =>
  u.click((await actions()).getByRole("button", { name: "More" }));
const menuLabels = () =>
  Array.from(
    within(document.querySelector<HTMLElement>(".actions")!)
      .getByRole("menu", { name: "More" })
      .querySelectorAll<HTMLElement>("[role=menuitem]"),
  ).map((e) => e.textContent!.trim());
const sent = (key: string) => calls.filter((c) => c.key === key).map((c) => c.body);
const here = () => location.pathname + location.search;

beforeEach(() => {
  calls.length = 0;
  player.play.mockClear();
  localStorage.clear();
});

describe("a movies playlist", () => {
  it("shows its name, count and length, its entries in order, and Play at the first", async () => {
    open();
    expect(await screen.findByRole("heading", { level: 1, name: "Date night" })).toBeTruthy();
    expect(document.querySelector(".meta")!.textContent).toBe("3 movies8m");
    const list = screen.getByRole("region", { name: "Entries" });
    expect(within(list).getAllByRole("listitem").length).toBe(3);
    expect([...list.querySelectorAll(".qrow .tr b")].map((b) => b.firstChild!.textContent)).toEqual(
      ["Dune", "Messiah", "Heat"],
    );
    expect([...list.querySelectorAll(".tr .n")].map((n) => n.textContent)).toEqual(["1", "2", "3"]);
    const play = screen.getByRole("link", { name: "Play" });
    expect(play.getAttribute("href")).toBe(`/play/${uid(30)}?playlist=${L}&n=0`);
    expect(document.querySelector(".span1")!.textContent).toBe("1 of 3 · Dune");
    expect(document.querySelector(".qrow.cur")).toBeNull();
    expect(screen.getByRole("link", { name: "Playlists" }).getAttribute("href")).toBe(
      "/movies?view=playlists",
    );
  });
});

describe("a playlist with progress", () => {
  const withProgress = (extra = {}) =>
    open({
      [`GET ${P}/playlists/${L}/progress`]: prog(),
      [`GET ${P}/watch-state`]: page([{ itemId: uid(30), watched: true, positionMs: 0 }]),
      ...extra,
    });

  it("resumes at the current row by index, and marks it", async () => {
    withProgress();
    const play = await screen.findByRole("link", { name: "Resume" });
    expect(play.getAttribute("href")).toBe(`/play/${uid(31)}?playlist=${L}&n=1`);
    expect(document.querySelector(".actions .span1")!.textContent).toBe("2 of 3 · Messiah");
    const list = [...document.querySelectorAll(".tracks .qrow")];
    expect(list.map((e) => e.classList.contains("cur"))).toEqual([false, true, false]);
    expect(list.map((e) => e.getAttribute("aria-current"))).toEqual([null, "true", null]);
    expect(list.map((e) => e.querySelector(".art .dot") !== null)).toEqual([false, true, true]);
  });

  it("plays from the start once progress is complete", async () => {
    withProgress({ [`GET ${P}/playlists/${L}/progress`]: prog({ status: "complete" }) });
    const play = await screen.findByRole("link", { name: "Play" });
    expect(play.getAttribute("href")).toBe(`/play/${uid(30)}?playlist=${L}&n=0`);
    expect(document.querySelector(".qrow.cur")).toBeNull();
  });

  it("finds the row by its item when the list has shifted since", async () => {
    withProgress({
      [`GET ${P}/playlists/${L}/progress`]: prog({ index: 0, itemId: uid(32), entryId: uid(12) }),
    });
    const play = await screen.findByRole("link", { name: "Resume" });
    expect(play.getAttribute("href")).toBe(`/play/${uid(32)}?playlist=${L}&n=2`);
  });

  it("holds the progress rows first in More and the owner's actions last", async () => {
    withProgress();
    const u = userEvent.setup();
    await more(u);
    expect(menuLabels()).toEqual([
      "Start over",
      "Skip to next",
      "Clear progress",
      "Watch together",
      "Add to playlist",
      "Add to station",
      "Share",
      "Rename",
      "Set image",
      "Delete",
    ]);
  });

  it("starts over at row 0 as a new run", async () => {
    withProgress({
      [`PUT ${P}/playlists/${L}/progress`]: prog({ index: 0, itemId: uid(30), entryId: uid(11) }),
    });
    const u = userEvent.setup();
    await more(u);
    await u.click(screen.getByRole("menuitem", { name: "Start over" }));
    await waitFor(() => expect(here()).toBe(`/play/${uid(30)}?playlist=${L}&n=0&pos=0`));
    expect(sent(`PUT ${P}/playlists/${L}/progress`)).toEqual([
      { index: 0, itemId: uid(30), restart: true, skip: false },
    ]);
  });

  it("skips to the next row and clears progress, reading the page again after each", async () => {
    let cleared = false;
    withProgress({
      [`GET ${P}/playlists/${L}/progress`]: () =>
        cleared ? json({ code: "not_found", message: "x" }, 404) : prog(),
      [`PUT ${P}/playlists/${L}/progress`]: prog({ index: 2 }),
      [`DELETE ${P}/playlists/${L}/progress`]: () => ((cleared = true), none()),
    });
    const u = userEvent.setup();
    await more(u);
    await u.click(screen.getByRole("menuitem", { name: "Skip to next" }));
    await waitFor(() => expect(sent(`PUT ${P}/playlists/${L}/progress`).length).toBe(1));
    expect(sent(`PUT ${P}/playlists/${L}/progress`)[0]).toEqual({
      index: 1,
      itemId: uid(31),
      restart: false,
      skip: true,
    });
    await more(u);
    await u.click(screen.getByRole("menuitem", { name: "Clear progress" }));
    expect(await screen.findByRole("link", { name: "Play" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Resume" })).toBeNull();
  });
});

describe("the owner's actions", () => {
  it("renames, then deletes, going back to the kind's playlists", async () => {
    let name = "Date night";
    open({
      [`GET ${P}/playlists/${L}`]: () => pl({ name }),
      [`PUT ${P}/playlists/${L}`]: (b: { name: string }) => ((name = b.name), pl({ name })),
      [`DELETE ${P}/playlists/${L}`]: none,
      [`GET ${P}/playlists`]: page([]),
    });
    const u = userEvent.setup();
    await more(u);
    await u.click(screen.getByRole("menuitem", { name: "Rename" }));
    const dlg = screen.getByRole("dialog", { name: "Rename playlist" });
    const field = within(dlg).getByLabelText("Name") as HTMLInputElement;
    expect(field.value).toBe("Date night");
    await u.clear(field);
    await u.type(field, "Movie night");
    await u.click(within(dlg).getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Movie night" })).toBeTruthy();
    expect(sent(`PUT ${P}/playlists/${L}`)).toEqual([{ name: "Movie night", kind: "movies" }]);
    expect(screen.queryByRole("dialog")).toBeNull();

    await more(u);
    await u.click(screen.getByRole("menuitem", { name: "Delete" }));
    const confirm = screen.getByRole("dialog", { name: "Delete Movie night?" });
    expect(
      within(confirm).getByText("The playlist goes; what it lists stays in your library."),
    ).toBeTruthy();
    await u.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(here()).toBe("/movies?view=playlists"));
    expect(calls.some((c) => c.key === `DELETE ${P}/playlists/${L}`)).toBe(true);
  });

  it("says a station plays the playlist when it cannot be deleted, and stays open", async () => {
    open({
      [`DELETE ${P}/playlists/${L}`]: () => json({ code: "conflict", message: "in use" }, 409),
    });
    const u = userEvent.setup();
    await more(u);
    await u.click(screen.getByRole("menuitem", { name: "Delete" }));
    const confirm = screen.getByRole("dialog");
    await u.click(within(confirm).getByRole("button", { name: "Delete" }));
    expect((await within(confirm).findByRole("alert")).textContent).toBe(
      "A station plays this playlist. Delete the station or give it another playlist first.",
    );
    expect(here()).toBe(`/playlist/${L}`);
  });

  it("edits a smart playlist's rules, which its titles follow, and has no row to remove", async () => {
    const rules = {
      match: "all",
      groups: [{ match: "all", conditions: [{ field: "title", operator: "is", text: "Dune" }] }],
      order: { descending: false },
    };
    open(
      {
        [`GET ${P}/playlists/${L}`]: pl({ smart: true, itemCount: 1 }),
        [`GET ${P}/playlists/${L}/rules`]: rules,
        [`PUT ${P}/playlists/${L}/rules`]: rules,
      },
      [entry(0)],
    );
    const u = userEvent.setup();
    expect(
      await within(await screen.findByRole("heading", { level: 1 })).findByRole("img", {
        name: "Smart Playlist",
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
    expect(screen.queryByText("Drag a row to reorder.")).toBeNull();
    await more(u);
    await u.click(screen.getByRole("menuitem", { name: "Edit rules…" }));
    const sheet = screen.getByRole("dialog", { name: "Edit rules" });
    expect((within(sheet).getByLabelText("Value") as HTMLInputElement).value).toBe("Dune");
    expect((within(sheet).getByLabelText("Kind") as HTMLSelectElement).disabled).toBe(true);
    await u.selectOptions(within(sheet).getByLabelText("Operator"), "is not");
    await u.click(within(sheet).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(`PUT ${P}/playlists/${L}/rules`)).toEqual([
      {
        match: "all",
        groups: [
          { match: "all", conditions: [{ field: "title", operator: "isNot", text: "Dune" }] },
        ],
        order: { descending: false },
      },
    ]);
    // The name is unchanged, so the playlist itself is not written.
    expect(calls.some((c) => c.key === `PUT ${P}/playlists/${L}`)).toBe(false);
  });

  it("offers Remove image only with an image, and sets one from a file", async () => {
    const png = new File([new Uint8Array([1, 2, 3])], "red.png", { type: "image/png" });
    let image: string | undefined;
    open(
      {
        [`GET ${P}/playlists/${L}`]: () => pl({ imageUrl: image }),
        [`PUT ${P}/playlists/${L}/image`]: () => (
          (image = "/api/v2/x?v=1"),
          pl({ imageUrl: image })
        ),
        [`DELETE ${P}/playlists/${L}/image`]: () => ((image = undefined), none()),
      },
      [],
    );
    const u = userEvent.setup();
    await more(u);
    expect(screen.queryByRole("menuitem", { name: "Remove image" })).toBeNull();
    await u.click(screen.getByRole("menuitem", { name: "Set image" }));
    const dlg = await screen.findByRole("dialog", { name: "Set image" });
    expect(await within(dlg).findByText("Nothing in it has artwork to pick.")).toBeTruthy();
    await u.upload(within(dlg).getByLabelText("Upload a file"), png);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const put = calls.find((c) => c.key === `PUT ${P}/playlists/${L}/image`)!;
    expect(put).toBeTruthy();
    await waitFor(() =>
      expect(document.querySelector(".detail img.artimg")?.getAttribute("src")).toBe(
        "/api/v2/x?v=1",
      ),
    );
    await more(u);
    await u.click(screen.getByRole("menuitem", { name: "Remove image" }));
    await waitFor(() => expect(document.querySelector(".detail img.artimg")).toBeNull());
    await more(u);
    expect(screen.queryByRole("menuitem", { name: "Remove image" })).toBeNull();
  });

  it("offers each title's artwork and sets the one picked, or a link", async () => {
    open(
      {
        [`PUT ${P}/playlists/${L}/image`]: pl(),
      },
      [
        entry(0, {
          item: item(30, "movie", {
            parsedTitle: "Dune",
            posterUrl: "/p.jpg",
            backdropUrl: "/b.jpg",
          }),
        }),
      ],
    );
    const u = userEvent.setup();
    await more(u);
    await u.click(screen.getByRole("menuitem", { name: "Set image" }));
    const dlg = await screen.findByRole("dialog", { name: "Set image" });
    await u.click(await within(dlg).findByRole("listitem", { name: "Dune, backdrop" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(`PUT ${P}/playlists/${L}/image`)).toEqual([{ itemId: uid(30), kind: "backdrop" }]);

    await more(u);
    await u.click(screen.getByRole("menuitem", { name: "Set image" }));
    const again = await screen.findByRole("dialog", { name: "Set image" });
    await u.type(within(again).getByLabelText("Paste an image link"), "https://x.test/a.png");
    await u.click(within(again).getByRole("button", { name: "Use link" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(`PUT ${P}/playlists/${L}/image`)[1]).toEqual({ url: "https://x.test/a.png" });
  });

  it("keeps the image dialog open on the server's refusal and shows it", async () => {
    open({
      [`PUT ${P}/playlists/${L}/image`]: () =>
        json({ code: "invalid", message: "Not an image." }, 400),
    });
    const u = userEvent.setup();
    await more(u);
    await u.click(screen.getByRole("menuitem", { name: "Set image" }));
    const dlg = await screen.findByRole("dialog", { name: "Set image" });
    await u.type(within(dlg).getByLabelText("Paste an image link"), "https://x.test/a.png");
    await u.click(within(dlg).getByRole("button", { name: "Use link" }));
    expect((await within(dlg).findByRole("alert")).textContent).toBe("Not an image.");
  });
});

describe("a playlist's entries", () => {
  it("moves a row with Alt+ArrowUp, reading both lists back and focusing it where it went", async () => {
    let list = entries;
    open(
      {
        [`GET ${P}/playlists/${L}/entries`]: () => page(list),
        [`GET ${P}/playlists/${L}/play-order`]: () => page(rows(list)),
        [`PUT ${P}/playlists/${L}/entries/${uid(11)}`]: () => (
          (list = [entries[1], entries[0], entries[2]]),
          entries[1]
        ),
      },
      entries,
    );
    const u = userEvent.setup();
    const second = (await screen.findAllByRole("button", { name: /Messiah/ }))[0];
    second.focus();
    await u.keyboard("{Alt>}{ArrowUp}{/Alt}");
    await waitFor(() =>
      expect(
        [...document.querySelectorAll(".qrow .tr b")].map((b) => b.firstChild!.textContent),
      ).toEqual(["Messiah", "Dune", "Heat"]),
    );
    expect(sent(`PUT ${P}/playlists/${L}/entries/${uid(11)}`)).toEqual([
      { itemId: uid(31), position: 0 },
    ]);
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector(".qrow .tr")));
  });

  it("moves nothing past the ends, and a drag moves a row to where it drops", async () => {
    let list = entries;
    open({
      [`GET ${P}/playlists/${L}/entries`]: () => page(list),
      [`GET ${P}/playlists/${L}/play-order`]: () => page(rows(list)),
      [`PUT ${P}/playlists/${L}/entries/${uid(10)}`]: () => (
        (list = [entries[1], entries[2], entries[0]]),
        entries[0]
      ),
    });
    const u = userEvent.setup();
    const [first] = await screen.findAllByRole("button", { name: /Dune/ });
    first.focus();
    await u.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(calls.some((c) => c.key.startsWith("PUT"))).toBe(false);
    const li = document.querySelectorAll(".tracks .qrow");
    const data = { setData: () => {} };
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.dragStart(li[0], { dataTransfer: data });
    fireEvent.dragOver(li[2], { dataTransfer: data });
    expect(li[2].classList.contains("over")).toBe(true);
    fireEvent.drop(li[2], { dataTransfer: data });
    await waitFor(() =>
      expect(sent(`PUT ${P}/playlists/${L}/entries/${uid(10)}`)).toEqual([
        { itemId: uid(30), position: 2 },
      ]),
    );
    expect(await screen.findByText("Drag a row to reorder.")).toBeTruthy();
  });

  it("removes a row, and shows a write's failure by the controls", async () => {
    let list = entries;
    let fail = true;
    open({
      [`GET ${P}/playlists/${L}/entries`]: () => page(list),
      [`GET ${P}/playlists/${L}/play-order`]: () => page(rows(list)),
      [`DELETE ${P}/playlists/${L}/entries/${uid(10)}`]: () =>
        fail
          ? json({ code: "boom", message: "Could not remove it." }, 500)
          : ((list = list.slice(1)), none()),
    });
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "Remove Dune" }));
    expect((await screen.findAllByRole("alert")).map((a) => a.textContent)).toContain(
      "Could not remove it.",
    );
    expect(screen.getAllByRole("listitem").length).toBe(3);
    fail = false;
    await u.click(screen.getByRole("button", { name: "Remove Dune" }));
    await waitFor(() => expect(screen.getAllByRole("listitem").length).toBe(2));
    expect(screen.queryAllByRole("alert").filter((a) => a.textContent)).toEqual([]);
  });

  it("says so when it is empty", async () => {
    open({}, []);
    expect(await screen.findByText("Nothing here yet.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Play" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Shuffle" })).toBeNull();
    expect(screen.queryByText("Drag a row to reorder.")).toBeNull();
  });

  it("shows a container entry as one row and plays the play order from its first row", async () => {
    const tv = pl({ kind: "tv", itemCount: 13 });
    open(
      {
        [`GET ${P}/playlists/${L}`]: tv,
        [`GET ${P}/playlists/${L}/play-order`]: page([
          { entryId: uid(11), itemId: uid(21), kind: "episode" },
          { entryId: uid(12), itemId: uid(30), kind: "episode" },
        ]),
      },
      [
        {
          ...entry(0),
          kind: "season",
          itemId: uid(11),
          itemCount: 12,
          durationMs: 3_600_000,
          item: item(11, "season", { parentId: uid(10), seasonNumber: 1 }),
          show: item(10, "show", { parsedTitle: "Slow Burn" }),
        },
        {
          ...entry(1),
          kind: "episode",
          itemId: uid(30),
          item: item(30, "episode", { seasonNumber: 2, episodeNumber: 4 }),
          show: item(31, "show"),
        },
      ],
    );
    const first = (await screen.findAllByRole("button", { name: /Slow Burn/ }))[0];
    expect(first.querySelector("b")!.textContent).toBe("Slow Burn · Season 112 episodes");
    expect(document.querySelector(".meta")!.textContent).toBe("13 episodes8m");
    expect(document.querySelectorAll(".qrow").length).toBe(2);
    // Two entries over two rows number each; a container's twelve would not.
    expect((await screen.findByRole("link", { name: "Play" })).getAttribute("href")).toBe(
      `/play/${uid(21)}?playlist=${L}&n=0`,
    );
    const u = userEvent.setup();
    await u.click(first);
    expect(here()).toBe(`/season/${uid(11)}`);
  });

  it("numbers no row when one entry stands for several", async () => {
    open(
      {
        [`GET ${P}/playlists/${L}/play-order`]: page([
          { entryId: uid(10), itemId: uid(30), kind: "movie" },
          { entryId: uid(10), itemId: uid(33), kind: "movie" },
        ]),
      },
      [entry(0)],
    );
    await screen.findByRole("region", { name: "Entries" });
    expect(document.querySelector(".tr .n")).toBeNull();
  });
});

describe("what is read-only", () => {
  const kidRoutes = (extra = {}) => ({
    [`GET /profiles/${uid(2)}/playlists/${L}`]: pl({
      profileId: uid(2),
      access: "read",
      ownerName: "Helga",
    }),
    [`GET /profiles/${uid(2)}/playlists/${L}/entries`]: page(entries),
    [`GET /profiles/${uid(2)}/playlists/${L}/play-order`]: page(rows()),
    [`GET /profiles/${uid(2)}/playlists/${L}/progress`]: prog(),
    [`GET /profiles/${uid(2)}/watch-state`]: page([]),
    [`GET /profiles/${uid(2)}/favorites`]: page([]),
    ...extra,
  });
  const kid = (extra = {}) =>
    renderApp(
      `/playlist/${L}`,
      shell({ "GET /me": me(2), "GET /watch-together": page([]), ...kidRoutes(extra) }),
    );

  it("lets a kid read, say who shared it and play, but not edit, add or own", async () => {
    kid();
    expect(await screen.findByRole("link", { name: "Resume" })).toBeTruthy();
    expect(document.querySelector(".meta")!.textContent).toBe("3 movies8mShared by Helga");
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
    expect(screen.queryByText("Drag a row to reorder.")).toBeNull();
    expect(document.querySelector(".qrow")!.hasAttribute("draggable")).toBe(false);
    const u = userEvent.setup();
    await more(u);
    expect(menuLabels()).toEqual([
      "Start over",
      "Skip to next",
      "Clear progress",
      "Watch together",
    ]);
  });

  it("offers a profile with read access no edits and none of the owner's rows", async () => {
    open({ [`GET ${P}/playlists/${L}`]: pl({ access: "read", ownerName: "Wren" }) });
    expect(await screen.findByRole("heading", { level: 1, name: "Date night" })).toBeTruthy();
    expect(document.querySelector(".meta")!.textContent).toBe("3 movies8mShared by Wren");
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
    const u = userEvent.setup();
    await more(u);
    expect(menuLabels()).toEqual(["Watch together", "Add to playlist", "Add to station"]);
  });

  it("lets a profile with write access edit entries but leaves the playlist to its owner", async () => {
    open({ [`GET ${P}/playlists/${L}`]: pl({ access: "write", ownerName: "Wren" }) });
    expect(await screen.findAllByRole("button", { name: /^Remove / })).toHaveLength(3);
    const u = userEvent.setup();
    await more(u);
    expect(menuLabels()).toEqual(["Watch together", "Add to playlist", "Add to station"]);
  });

  it("keeps a smart list's rows fixed whoever owns it", async () => {
    open({ [`GET ${P}/playlists/${L}`]: pl({ smart: true }) });
    await screen.findByRole("region", { name: "Entries" });
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
  });
});

describe("Play, Shuffle and the watched mark", () => {
  it("shuffles each playable title once from its start, never the unavailable", async () => {
    const list = [
      entry(0),
      entry(1, { item: item(31, "movie", { parsedTitle: "Messiah", unavailable: true }) }),
    ];
    open({}, list);
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "Shuffle" }));
    expect(here()).toBe(`/play/${uid(30)}?pos=0&shuffle=0`);
  });

  it("marks every title watched from the Watched button, and unwatched once all are", async () => {
    let unwatched = 3;
    open({
      [`GET ${P}/playlists/${L}`]: () => pl({ unwatchedCount: unwatched }),
      [`PUT ${P}/watch-state/batch`]: () => ((unwatched = 0), none()),
    });
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "Mark as watched" }));
    expect(await screen.findByRole("button", { name: "Mark as unwatched" })).toBeTruthy();
    expect(sent(`PUT ${P}/watch-state/batch`)).toEqual([{ itemIds: [L], watched: true }]);
  });

  it("has no Watched button where the server counts none", async () => {
    open({ [`GET ${P}/playlists/${L}`]: pl({ unwatchedCount: undefined }) });
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("button", { name: /Mark as/ })).toBeNull();
  });

  it("stars the playlist, which starts disabled until its favorites are known", async () => {
    open({
      [`PUT ${P}/favorites/${L}`]: none,
      [`GET ${P}/favorites`]: page([]),
    });
    const u = userEvent.setup();
    const star = await screen.findByRole("button", { name: "Favorite" });
    await waitFor(() => expect((star as HTMLButtonElement).disabled).toBe(false));
    expect(star.getAttribute("aria-pressed")).toBe("false");
    await u.click(star);
    await waitFor(() => expect(star.getAttribute("aria-pressed")).toBe("true"));
    expect(calls.some((c) => c.key === `PUT ${P}/favorites/${L}`)).toBe(true);
  });
});

describe("a music playlist", () => {
  const song = (n: number, title: string) => ({
    id: uid(60 + n),
    title,
    artistId: uid(70),
    artistName: "Radiohead",
    albumId: uid(80),
    albumTitle: "In Rainbows",
    durationMs: 240_000,
  });
  const songEntry = (n: number, title: string): Record<string, unknown> => ({
    id: uid(40 + n),
    playlistId: L,
    position: n,
    itemId: uid(60 + n),
    kind: "song",
    itemCount: 1,
    durationMs: 240_000,
    song: song(n, title),
    addedAt: ts,
  });
  const list = [songEntry(0, "15 Step"), songEntry(1, "Nude")];
  const musicRoutes = (extra = {}) => ({
    [`GET ${P}/playlists/${L}`]: pl({ kind: "music", itemCount: 2, unwatchedCount: undefined }),
    [`GET ${P}/playlists/${L}/play-order`]: page(
      list.map((e) => ({ entryId: e.id, itemId: e.itemId, kind: "song", song: e.song })),
    ),
    ...extra,
  });

  it("lists songs with their artist and album, and plays them as a queue from the page", async () => {
    open(musicRoutes(), list);
    const u = userEvent.setup();
    expect(await screen.findByRole("heading", { level: 1, name: "Date night" })).toBeTruthy();
    expect(document.querySelector(".meta")!.textContent).toBe("2 songs8m");
    expect([...document.querySelectorAll(".tracks .tr b")].map((b) => b.textContent)).toEqual([
      "15 StepRadiohead · In Rainbows",
      "NudeRadiohead · In Rainbows",
    ]);
    expect(screen.queryByRole("link", { name: "Play" })).toBeNull();
    await u.click(screen.getByRole("button", { name: "Play" }));
    expect(player.play).toHaveBeenCalledWith(
      [list[0].song, list[1].song],
      0,
      "Date night",
      `/playlist/${L}`,
      { shuffle: false, playlistId: L },
    );
    await u.click(screen.getAllByRole("button", { name: /Nude/ })[0]);
    expect(player.play.mock.calls[1][1]).toBe(1);
  });

  it("shuffles from a random song", async () => {
    open(musicRoutes(), list);
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "Shuffle" }));
    expect(player.play.mock.calls[0][4]).toEqual({ shuffle: true, playlistId: L });
  });

  it("gives each song a star and a More with Go to artist and album, and Add rows to an adult", async () => {
    open(musicRoutes({ [`GET ${P}/favorites`]: page([{ itemId: uid(61), kind: "song" }]) }), list);
    const u = userEvent.setup();
    const row = (await screen.findAllByRole("listitem")).find((e) =>
      e.textContent?.includes("Nude"),
    )!;
    await waitFor(() =>
      expect(
        within(row).getByRole("button", { name: "Favorite" }).getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    await u.click(within(row).getByRole("button", { name: "More" }));
    expect(
      within(row)
        .getAllByRole("menuitem")
        .map((e) => e.textContent!.trim()),
    ).toEqual(["Go to artist", "Go to album", "Add to playlist", "Add to station"]);
    expect(within(row).getByRole("menuitem", { name: "Go to album" }).getAttribute("href")).toBe(
      `/album/${uid(80)}`,
    );
  });

  it("removes a song, renames and has no Watched button or Watch together", async () => {
    open(musicRoutes(), list);
    const u = userEvent.setup();
    await screen.findByRole("button", { name: "Remove 15 Step" });
    expect(screen.queryByRole("button", { name: /Mark as/ })).toBeNull();
    await more(u);
    expect(menuLabels()).toEqual([
      "Add to playlist",
      "Add to station",
      "Share",
      "Rename",
      "Set image",
      "Delete",
    ]);
  });
});
