// The album and artist pages: their controls, and the rows of their song lists.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, renderApp, until } from "../test-support";
import { music, resetMusic } from "./engine";
import { base, json, none, page, resetSessions, stubBrowser, ts } from "./test-fixtures";

vi.mock("hls.js", () => ({ default: class {} }));
// What the playlists batch fills in: a row or a button that says what it adds.
vi.mock("./seams", () => ({
  AddToPlaylist: ({ row }: { row?: boolean }) =>
    row ? <button role="menuitem">Add to playlist</button> : <button>Add to playlist</button>,
  AddToStation: ({ row }: { row?: boolean }) =>
    row ? <button role="menuitem">Add to station</button> : <button>Add to station</button>,
  AddAllToPlaylist: () => null,
  AddAllToStation: () => null,
  NewPlaylist: () => null,
}));

const favs = `/profiles/${uid(1)}/favorites`;
const routes = (active = 1) => ({
  ...base(active),
  [`GET ${favs}`]: (_: unknown, u: URL) =>
    page(
      u.searchParams.get("kind") === "song"
        ? [{ itemId: uid(2), kind: "song", createdAt: ts }]
        : [],
    ),
  [`PUT ${favs}/${uid(1)}`]: none,
});

beforeEach(async () => {
  resetMusic();
  await new Promise((r) => setTimeout(r, 0));
  calls.length = 0;
  resetSessions();
  localStorage.clear();
  stubBrowser();
});

const open = async (path: string, fetch = routes()) => {
  renderApp(path, fetch);
  await waitFor(() => expect(document.querySelector(".tracks .qrow")).toBeTruthy());
};
const songFavReads = () =>
  calls.filter((c) => c.key === `GET ${favs}` && c.query.includes("kind=song"));
const rowsOf = async (u: ReturnType<typeof userEvent.setup>, more: HTMLElement) => {
  await u.click(more);
  return within(more.closest(".dropwrap") as HTMLElement)
    .getAllByRole("menuitem")
    .map((e) => e.textContent);
};
const pageMore = () => document.querySelector<HTMLElement>(".actions [aria-label=More]");
const songMore = (i: number) =>
  document.querySelectorAll(".qrow")[i].querySelector<HTMLElement>("[aria-label=More]")!;
const label = (e: Element) =>
  e.matches(".dropwrap") ? "More" : (e.getAttribute("aria-label") ?? e.textContent);

describe("album and artist controls", () => {
  it.each([`/album/${uid(100)}`, `/artist/${uid(50)}`])(
    "orders Play, an icon-only Shuffle, Favorite and More on %s, with no Watched",
    async (path) => {
      await open(path);
      const bar = document.querySelector(".actions")!;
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
      expect(bar.textContent).not.toMatch(/Watched/);
    },
  );

  it("starts a shuffled album from a random song, and Play from the first", async () => {
    await open(`/album/${uid(100)}`);
    const u = userEvent.setup();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    await u.click(screen.getByRole("button", { name: "Shuffle" }));
    await until(() => music()?.pb);
    expect(music()!.q.shuffle).toBe(true);
    expect(music()!.q.current!.id).toBe(uid(3));
    vi.restoreAllMocks();
    await u.click(within(screen.getByRole("main")).getByRole("button", { name: "Play" }));
    await waitFor(() => expect(music()!.q.current!.id).toBe(uid(1)));
    expect(music()!.q.shuffle).toBe(false);
  });

  it("puts Go to artist, Add to playlist and Add to station in the album's More", async () => {
    await open(`/album/${uid(100)}`);
    const u = userEvent.setup();
    expect(await rowsOf(u, pageMore()!)).toEqual([
      "Go to artist",
      "Add to playlist",
      "Add to station",
    ]);
    expect(
      within(pageMore()!.closest(".dropwrap") as HTMLElement)
        .getByRole("menuitem", { name: "Go to artist" })
        .getAttribute("href"),
    ).toBe(`/artist/${uid(50)}`);
  });

  it("puts Add to playlist and Add to station in the artist's More", async () => {
    await open(`/artist/${uid(50)}`);
    expect(await rowsOf(userEvent.setup(), pageMore()!)).toEqual([
      "Add to playlist",
      "Add to station",
    ]);
    expect(songFavReads().length).toBe(1);
  });

  it("gives a kid no Add rows, and an artist page no More", async () => {
    await open(`/album/${uid(100)}`, routes(2));
    const u = userEvent.setup();
    expect(await rowsOf(u, pageMore()!)).toEqual(["Go to artist"]);
    expect(await rowsOf(u, songMore(0))).toEqual(["Go to artist"]);
  });

  it("gives a kid's artist page no More of its own, and Go to album on its songs", async () => {
    await open(`/artist/${uid(50)}`, routes(2));
    expect(pageMore()).toBeNull();
    expect(await rowsOf(userEvent.setup(), songMore(0))).toEqual(["Go to album"]);
  });

  it("puts the star after the song length, then More, on every album row", async () => {
    await open(`/album/${uid(100)}`);
    const lis = [...document.querySelectorAll(".qrow")];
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
    await open(`/album/${uid(100)}`);
    const stars = () => [...document.querySelectorAll<HTMLButtonElement>(".qrow .star")];
    await waitFor(() =>
      expect(stars().map((b) => b.getAttribute("aria-pressed"))).toEqual([
        "false",
        "true",
        "false",
        "false",
      ]),
    );
    expect(stars().every((b) => !b.disabled)).toBe(true);
    const u = userEvent.setup();
    await u.click(stars()[0]);
    await waitFor(() => expect(stars()[0].getAttribute("aria-pressed")).toBe("true"));
    expect(calls.some((c) => c.key === `PUT ${favs}/${uid(1)}`)).toBe(true);
    expect(songFavReads().length).toBe(1);
    await u.click(songMore(0));
    expect(calls.some((c) => c.key === "POST /playback/sessions")).toBe(false);
    expect(music()?.q.current).toBeUndefined();
  });

  it("shows songs unstarred and enabled when favorites cannot be read", async () => {
    await open(`/album/${uid(100)}`, { ...routes(), [`GET ${favs}`]: () => json({}, 500) });
    const stars = () => [...document.querySelectorAll<HTMLButtonElement>(".qrow .star")];
    await waitFor(() => expect(stars().some((b) => b.disabled)).toBe(false));
    expect(stars().map((b) => b.getAttribute("aria-pressed"))).toEqual(Array(4).fill("false"));
  });

  it("hides the page's own Go to in a song's More", async () => {
    await open(`/album/${uid(100)}`);
    const u = userEvent.setup();
    expect(await rowsOf(u, songMore(0))).toEqual([
      "Go to artist",
      "Add to playlist",
      "Add to station",
    ]);
  });

  it("names a guest performer, the album artist already being in the header", async () => {
    await open(`/album/${uid(100)}`, {
      ...routes(),
      "GET /music/songs": page([
        {
          ...(routes()["GET /music/songs"] as { items: Record<string, unknown>[] }).items[0],
          artistId: uid(77),
          artistName: "Thom Yorke",
        },
        (routes()["GET /music/songs"] as { items: unknown[] }).items[1],
      ]),
    });
    const rows = [...document.querySelectorAll(".qrow .tr b")].map((b) => b.textContent);
    expect(rows).toEqual(["15 StepThom Yorke", "Bodysnatchers"]);
  });

  it("shows the album's header and the artist's other albums", async () => {
    await open(`/album/${uid(100)}`);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("In Rainbows");
    expect(document.querySelector(".meta .tag")!.textContent).toBe("Lossless");
    const more = screen.getByRole("region", { name: "More by Radiohead" });
    expect([...more.querySelectorAll("b")].map((b) => b.textContent)).toEqual(["Kid A"]);
    expect(document.querySelector(".back")!.getAttribute("href")).toBe(`/artist/${uid(50)}`);
  });

  it("shows an artist's popular songs and albums, and goes back to Artists", async () => {
    await open(`/artist/${uid(50)}`);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Radiohead");
    const popular = screen.getByRole("region", { name: "Popular" });
    expect(within(popular).getAllByRole("button", { name: /./ }).length).toBeGreaterThan(0);
    expect(
      calls.some((c) => c.key === "GET /music/songs" && c.query.includes("sort=popular&limit=5")),
    ).toBe(true);
    expect(screen.getByRole("region", { name: "Albums" })).toBeTruthy();
    expect(document.querySelector(".back")!.getAttribute("href")).toBe("/music?view=artists");
    await act(async () => {});
  });
});
