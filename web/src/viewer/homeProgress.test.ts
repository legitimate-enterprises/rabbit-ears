// Home's playlist and collection entries: they play inside the container and name its place.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../shared/api";
import { boot } from "../app";
import { uid } from "../api/uid";

vi.mock("hls.js", () => ({
  default: class {
    static isSupported = () => true;
    static Events = { ERROR: "e", MANIFEST_PARSED: "m", LEVEL_SWITCHED: "l" };
  },
}));

const ts = "2026-01-01T00:00:00Z";
const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
const acct = {
  id: uid(1),
  kind: "adult",
  name: "Bea",
  isAdmin: false,
  hasPin: false,
  pinLocked: false,
  pending: false,
  filterMode: "ratings",
  createdAt: ts,
  modifiedAt: ts,
};
const item = (id: number, kind: string, name: string) => ({
  id: uid(id),
  libraryId: uid(1),
  kind,
  parsedTitle: name,
  addedAt: ts,
  createdAt: ts,
  modifiedAt: ts,
  metadata: { runtimeMinutes: 100 },
});
const state = (id: number, positionMs: number, editionId?: string) => ({
  itemId: uid(id),
  watched: false,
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

let rows: unknown[] = [];
const server = async (req: Request) => {
  const key = `${req.method} ${new URL(req.url, "http://x").pathname.replace("/api/v2", "")}`;
  const routes: Record<string, unknown> = {
    "GET /health": { status: "ok", version: "1.0.0", setupRequired: false },
    "GET /me": {
      device: { id: uid(1) },
      account: acct,
      activeProfileId: uid(1),
      household: { id: uid(1), name: "Bea", adultId: uid(1), createdAt: ts },
      profiles: [acct],
    },
    [`GET /profiles/${uid(1)}/home`]: { rows },
    "GET /genres": { items: [] },
  };
  return key in routes
    ? json(routes[key])
    : new Response(JSON.stringify({ code: "not_found", message: key }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
};

beforeEach(() => {
  document.body.replaceChildren();
  setToken("t");
});
afterEach(() => vi.useRealTimers());

const home = async (next: unknown[]) => {
  rows = next;
  location.hash = "#/";
  await new Promise((r) => setTimeout(r, 0));
  const r = document.body.appendChild(document.createElement("div"));
  await boot(r, { fetch: server });
  await vi.waitFor(() => expect(r.querySelector(".hero, .strip")).toBeTruthy());
  return r;
};
const watching = (...entries: unknown[]) => ({ kind: "continue_watching", entries });
const nextUp = (...entries: unknown[]) => ({ kind: "next_up", entries });
const lines = (r: Element) =>
  [...r.querySelectorAll(".hero-tile p.line")].map((p) => p.textContent);
const hrefs = (r: Element) => [...r.querySelectorAll(".also a")].map((a) => a.getAttribute("href"));

describe("Continue watching in a container", () => {
  it("resumes a playlist's item inside the playlist and names its place under the time left", async () => {
    const r = await home([
      watching(inPlaylist({ item: item(10, "movie", "Iron Man"), watchState: state(10, 60_000) })),
    ]);
    expect(lines(r)).toEqual(["1h 39m left", "4 of 27 in MCU Chronological"]);
    expect(r.querySelector(".hero-tile .btn.p")!.getAttribute("href")).toBe(
      `#/play/${uid(10)}?playlist=${uid(50)}&n=3`,
    );
    expect(r.querySelector(".hero-tile .btn.g")!.getAttribute("href")).toBe(`#/movie/${uid(10)}`);
  });

  it("resumes a collection's movie inside the collection, in the edition its position is in", async () => {
    const r = await home([
      watching(
        inCollection({ item: item(10, "movie", "Dune"), watchState: state(10, 60_000, uid(9)) }),
      ),
    ]);
    expect(lines(r)[1]).toBe("2 of 3 in Dune Saga");
    expect(r.querySelector(".hero-tile .btn.p")!.getAttribute("href")).toBe(
      `#/play/${uid(10)}?collection=${uid(60)}&edition=${uid(9)}`,
    );
  });

  it("leaves a playlist's edition to the player", async () => {
    const r = await home([
      watching(
        inPlaylist({ item: item(10, "movie", "Iron Man"), watchState: state(10, 60_000, uid(9)) }),
      ),
    ]);
    expect(r.querySelector(".hero-tile .btn.p")!.getAttribute("href")).toBe(
      `#/play/${uid(10)}?playlist=${uid(50)}&n=3`,
    );
  });

  it("plays a YouTube playlist's video inside the playlist", async () => {
    const r = await home([watching(inPlaylist({ video: video(20, "Talk", 30_000) }))]);
    expect(lines(r)[1]).toBe("4 of 27 in MCU Chronological");
    expect(r.querySelector(".hero-tile .btn.p")!.getAttribute("href")).toBe(
      `#/play/${uid(20)}?playlist=${uid(50)}&n=3`,
    );
    expect(r.querySelector(".hero-tile .btn.g")!.getAttribute("href")).toBe(`#/video/${uid(20)}`);
  });

  it("plays Also in progress rows inside their containers, without the place line", async () => {
    const r = await home([
      watching(
        { item: item(10, "movie", "Plain"), watchState: state(10, 60_000) },
        inPlaylist({ item: item(11, "movie", "Iron Man"), watchState: state(11, 60_000) }),
        inCollection({ item: item(12, "movie", "Dune"), watchState: state(12, 60_000, uid(9)) }),
        inPlaylist({ video: video(21, "Talk", 30_000) }),
      ),
    ]);
    expect(lines(r)).toEqual(["1h 39m left"]);
    expect(hrefs(r)).toEqual([
      `#/play/${uid(11)}?playlist=${uid(50)}&n=3`,
      `#/play/${uid(12)}?collection=${uid(60)}&edition=${uid(9)}`,
      `#/play/${uid(21)}?playlist=${uid(50)}&n=3`,
    ]);
    expect(r.querySelector(".also")!.textContent).not.toContain("MCU Chronological");
  });

  it("leaves an entry without a container as it was", async () => {
    const r = await home([
      watching({ item: item(10, "movie", "Plain"), watchState: state(10, 60_000, uid(9)) }),
    ]);
    expect(lines(r)).toEqual(["1h 39m left"]);
    expect(r.querySelector(".hero-tile .btn.p")!.getAttribute("href")).toBe(
      `#/play/${uid(10)}?edition=${uid(9)}`,
    );
  });
});

describe("Next up in a container", () => {
  const wide = (r: Element) => [...r.querySelectorAll(".strip a.wide")];

  it("shows the container's place in place of the show name and plays inside the container", async () => {
    const r = await home([
      nextUp(
        inPlaylist({ item: item(10, "movie", "Iron Man") }),
        inCollection({ item: item(11, "movie", "Dune: Part Two") }),
        { item: item(30, "episode", "Pilot"), show: item(31, "show", "Next Show") },
      ),
    ]);
    const [pl, co, ep] = wide(r);
    expect(pl.querySelector("b")!.textContent).toBe("Iron Man");
    expect(pl.querySelector(":scope > .sub")!.textContent).toBe("4 of 27 in MCU Chronological");
    expect(pl.getAttribute("href")).toBe(`#/play/${uid(10)}?playlist=${uid(50)}&n=3`);
    expect(pl.getAttribute("aria-label")).toBe("Play Iron Man, 4 of 27 in MCU Chronological");
    expect(pl.querySelector(".playmark")).toBeTruthy();
    expect(pl.querySelector(".dot")).toBeTruthy();
    expect(co.querySelector(":scope > .sub")!.textContent).toBe("2 of 3 in Dune Saga");
    expect(co.getAttribute("href")).toBe(`#/play/${uid(11)}?collection=${uid(60)}`);
    expect(ep.querySelector(".sub")!.textContent).toContain("Next Show");
    expect(ep.getAttribute("href")).toBe(`#/play/${uid(30)}`);
  });

  it("draws a YouTube video's tile with its thumbnail art", async () => {
    const r = await home([nextUp(inPlaylist({ video: video(20, "Talk") }))]);
    const t = wide(r)[0];
    expect(t.querySelector("b")!.textContent).toBe("Talk");
    expect(t.querySelector(":scope > .sub")!.textContent).toBe("4 of 27 in MCU Chronological");
    expect(t.querySelector(".art")!.getAttribute("data-ph")).toBe("video");
    expect(t.getAttribute("href")).toBe(`#/play/${uid(20)}?playlist=${uid(50)}&n=3`);
    expect(t.getAttribute("aria-label")).toBe("Play Talk, 4 of 27 in MCU Chronological");
  });
});
