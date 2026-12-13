// A collection page's place: Resume and its span, the current row, and the More progress rows.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../shared/api";
import { boot } from "../app";
import { at, calls, json, menuRows, mockFetch, none, root, until } from "../shared/testSupport";
import { uid } from "../api/uid";

vi.mock("hls.js", () => ({
  default: class {
    static isSupported = () => true;
  },
}));

const ts = "2026-01-01T00:00:00Z";
const acct = {
  id: uid(1),
  kind: "adult",
  name: "Helga",
  isAdmin: false,
  hasPin: false,
  pinLocked: false,
  pending: false,
  filterMode: "ratings",
  createdAt: ts,
  modifiedAt: ts,
};
const page = (items: unknown[]) => ({ items });
const movie = (id: number, name: string) => ({
  id: uid(id),
  libraryId: uid(1),
  kind: "movie",
  parsedTitle: name,
  parsedYear: 2000 + id,
  addedAt: ts,
  modifiedAt: ts,
});
const coll = {
  id: uid(8),
  name: "Dune saga",
  posterUrl: "/p.jpg",
  movieCount: 3,
  unwatchedCount: 2,
  inProgress: true,
  tmdbId: 8,
  overview: "",
  createdAt: ts,
  modifiedAt: ts,
};
const prog = (extra = {}) => ({
  collectionId: uid(8),
  status: "resuming",
  itemId: uid(31),
  index: 1,
  count: 3,
  startedAt: ts,
  changedAt: ts,
  ...extra,
});
const P = `/profiles/${uid(1)}`;
const routes = (progress: unknown, more: Record<string, unknown> = {}) => ({
  "GET /health": { status: "ok", version: "1.0.0", setupRequired: false },
  "GET /me": {
    device: { id: uid(1) },
    account: acct,
    activeProfileId: uid(1),
    household: { id: uid(1), name: "Helga", adultId: uid(1), createdAt: ts },
    profiles: [acct],
  },
  [`GET ${P}/watch-state`]: page([
    { itemId: uid(30), watched: true, positionMs: 0 },
    { itemId: uid(31), watched: false, positionMs: 60000 },
  ]),
  [`GET ${P}/show-progress`]: page([]),
  [`GET ${P}/favorites`]: page([]),
  "GET /genres": page([]),
  "GET /items": page([]),
  [`GET /collections/${uid(8)}`]: coll,
  [`GET /collections/${uid(8)}/movies`]: page([
    movie(30, "Dune"),
    movie(31, "Messiah"),
    movie(32, "Children"),
  ]),
  [`GET ${P}/collections/${uid(8)}/progress`]:
    progress === undefined ? () => json({ code: "not_found", message: "" }, 404) : progress,
  ...more,
});
const named = (r: ParentNode, label: string) =>
  [...r.querySelectorAll<HTMLElement>("button, a, [role^=menuitem]")].find(
    (b) => b.textContent === label || b.getAttribute("aria-label") === label,
  );

beforeEach(() => {
  calls.length = 0;
  setToken("tok");
  document.body.replaceChildren();
});

describe("collection page with progress", () => {
  it("resumes at the current movie, in its container, and marks its row", async () => {
    await at(`#/collection/${uid(8)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(routes(prog())) });
    await until(() => r.querySelector(".tracks"));
    const play = r.querySelector<HTMLAnchorElement>(".actions a.btn.p")!;
    expect(play.textContent).toBe("Resume");
    expect(play.getAttribute("href")).toBe(`#/play/${uid(31)}?collection=${uid(8)}`);
    expect(r.querySelector(".actions .span1")!.textContent).toBe("2 of 3 · Messiah");
    const rows = [...r.querySelectorAll(".tracks .qrow")];
    expect(rows.map((e) => e.classList.contains("cur"))).toEqual([false, true, false]);
    expect(rows[1].querySelector(".n svg")).not.toBeNull();
    expect(rows[0].querySelector(".n")!.textContent).toBe("1");
    expect(rows.map((e) => e.querySelector(".art .dot") !== null)).toEqual([false, true, true]);
  });

  it("offers Start over, Skip to next and Clear progress first in More, and sends each", async () => {
    await at(`#/collection/${uid(8)}`);
    const r = root();
    const put = vi.fn<(body: unknown) => unknown>(() => prog({ index: 2, itemId: uid(32) }));
    await boot(r, {
      fetch: mockFetch(
        routes(prog(), {
          [`PUT ${P}/collections/${uid(8)}/progress`]: put,
          [`DELETE ${P}/collections/${uid(8)}/progress`]: none,
        }),
      ),
    });
    await until(() => r.querySelector(".tracks"));
    const more = r.querySelector<HTMLElement>(".actions .icons button[aria-label=More]")!;
    expect(menuRows(more).map((e) => e.textContent)).toEqual([
      "Start over",
      "Skip to next",
      "Clear progress",
      "Watch together",
      "Add to playlist",
      "Add to station",
    ]);
    named(r, "Skip to next")!.click();
    await until(() => put.mock.calls.length);
    expect(put.mock.calls[0]).toEqual([
      { index: 1, itemId: uid(31), restart: false, skip: true },
      expect.anything(),
    ]);
    named(r, "Clear progress")!.click();
    await until(() => calls.some((c) => c.key.startsWith("DELETE")));
    named(r, "Start over")!.click();
    await until(() => location.hash.includes("pos=0"));
    expect(put.mock.calls.at(-1)![0]).toEqual({
      index: 0,
      itemId: uid(30),
      restart: true,
      skip: false,
    });
    expect(location.hash).toBe(`#/play/${uid(30)}?collection=${uid(8)}&pos=0`);
  });

  it("plays the first movie with no progress, and More has no progress rows", async () => {
    await at(`#/collection/${uid(8)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(routes(undefined)) });
    await until(() => r.querySelector(".tracks"));
    expect(r.querySelector(".actions a.btn.p")!.textContent).toBe("Play");
    expect(r.querySelector(".actions .span1")!.textContent).toBe("1 of 3 · Dune");
    expect(r.querySelector(".qrow.cur")).toBeNull();
    const more = r.querySelector<HTMLElement>(".actions .icons button[aria-label=More]")!;
    expect(menuRows(more).map((e) => e.textContent)).not.toContain("Clear progress");
  });

  it("plays from the start once progress is complete", async () => {
    await at(`#/collection/${uid(8)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch(routes(prog({ status: "complete", itemId: undefined, index: 3 }))),
    });
    await until(() => r.querySelector(".tracks"));
    expect(r.querySelector(".actions a.btn.p")!.textContent).toBe("Play");
    expect(r.querySelector(".qrow.cur")).toBeNull();
  });

  it("marks every movie watched from the collection's Watched button", async () => {
    await at(`#/collection/${uid(8)}`);
    const r = root();
    const batch = vi.fn<(body: unknown) => unknown>(() => ({}));
    await boot(r, {
      fetch: mockFetch(routes(prog(), { [`PUT ${P}/watch-state/batch`]: batch })),
    });
    await until(() => r.querySelector(".tracks"));
    r.querySelector<HTMLElement>(".actions button.mark")!.click();
    await until(() => batch.mock.calls.length);
    expect(batch.mock.calls[0][0]).toEqual({ itemIds: [uid(8)], watched: true });
  });
});

const mv = (id: number, name: string) => ({ ...movie(id, name), createdAt: ts });
const plist = (extra = {}) => ({
  id: uid(5),
  profileId: uid(1),
  access: "owner",
  name: "Weekend",
  kind: "movies",
  itemCount: 3,
  unwatchedCount: 2,
  durationMs: 0,
  createdAt: ts,
  modifiedAt: ts,
  ...extra,
});
const entryOf = (n: number, itemId: number, name: string) => ({
  id: uid(n),
  playlistId: uid(5),
  position: n - 11,
  itemCount: 1,
  durationMs: 0,
  addedAt: ts,
  kind: "movie",
  itemId: uid(itemId),
  item: mv(itemId, name),
});
const plRoutes = (progress: unknown, more: Record<string, unknown> = {}) => ({
  ...routes(undefined),
  [`GET ${P}/playlists/${uid(5)}`]: plist(),
  [`GET ${P}/playlists/${uid(5)}/entries`]: page([
    entryOf(11, 30, "Dune"),
    entryOf(12, 31, "Messiah"),
    entryOf(13, 32, "Children"),
  ]),
  [`GET ${P}/playlists/${uid(5)}/play-order`]: page(
    [
      [11, 30, "Dune"],
      [12, 31, "Messiah"],
      [13, 32, "Children"],
    ].map(([e, i, n]) => ({
      entryId: uid(e as number),
      itemId: uid(i as number),
      kind: "movie",
      item: mv(i as number, n as string),
    })),
  ),
  [`GET ${P}/playlists/${uid(5)}/progress`]:
    progress === undefined ? () => json({ code: "not_found", message: "" }, 404) : progress,
  ...more,
});
const plProg = (extra = {}) => ({
  playlistId: uid(5),
  status: "resuming",
  entryId: uid(12),
  itemId: uid(31),
  index: 1,
  count: 3,
  startedAt: ts,
  changedAt: ts,
  ...extra,
});

describe("playlist page with progress", () => {
  it("resumes at the current row by index, and marks it", async () => {
    await at(`#/playlist/${uid(5)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(plRoutes(plProg())) });
    await until(() => r.querySelector(".tracks"));
    const play = r.querySelector<HTMLAnchorElement>(".actions a.btn.p")!;
    expect(play.textContent).toBe("Resume");
    expect(play.getAttribute("href")).toBe(`#/play/${uid(31)}?playlist=${uid(5)}&n=1`);
    expect(r.querySelector(".actions .span1")!.textContent).toBe("2 of 3 · Messiah");
    const rows = [...r.querySelectorAll(".tracks .qrow")];
    expect(rows.map((e) => e.classList.contains("cur"))).toEqual([false, true, false]);
    expect(rows.map((e) => e.querySelector(".art .dot") !== null)).toEqual([false, true, true]);
  });

  it("holds the owner's actions last in More, after the progress rows", async () => {
    await at(`#/playlist/${uid(5)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(plRoutes(plProg())) });
    await until(() => r.querySelector(".tracks"));
    const more = r.querySelector<HTMLElement>(".actions .icons button[aria-label=More]")!;
    const labels = menuRows(more).map((e) => e.textContent);
    expect(labels).toEqual([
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
    await at(`#/playlist/${uid(5)}`);
    const r = root();
    const put = vi.fn<(body: unknown) => unknown>(() =>
      plProg({ index: 0, itemId: uid(30), entryId: uid(11) }),
    );
    await boot(r, {
      fetch: mockFetch(plRoutes(plProg(), { [`PUT ${P}/playlists/${uid(5)}/progress`]: put })),
    });
    await until(() => r.querySelector(".tracks"));
    named(r, "Start over")!.click();
    await until(() => location.hash.includes("pos=0"));
    expect(put.mock.calls[0][0]).toEqual({ index: 0, itemId: uid(30), restart: true, skip: false });
    expect(location.hash).toBe(`#/play/${uid(30)}?playlist=${uid(5)}&n=0&pos=0`);
  });

  it("shows Play and the first row with no progress", async () => {
    await at(`#/playlist/${uid(5)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(plRoutes(undefined)) });
    await until(() => r.querySelector(".tracks"));
    expect(r.querySelector(".actions a.btn.p")!.textContent).toBe("Play");
    expect(r.querySelector(".actions .span1")!.textContent).toBe("1 of 3 · Dune");
    expect(r.querySelector(".qrow.cur")).toBeNull();
  });
});
