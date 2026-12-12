// Home's tiles: no kind label, and the watched-status dot the library pages draw.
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
});
const state = (id: number, watched: boolean, positionMs = 0) => ({
  itemId: uid(id),
  watched,
  positionMs,
});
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
      { item: { ...item(10, "movie", "Unwatched Movie"), ...timed } },
      { item: item(11, "movie", "Partial Movie"), watchState: state(11, false, 5000) },
      { item: item(12, "movie", "Watched Movie"), watchState: state(12, true) },
    ],
  },
  {
    kind: "recently_added",
    entries: [
      { item: item(20, "show", "Fresh Show"), showProgress: progress(20, 4, 4) },
      { item: item(21, "show", "Started Show"), showProgress: progress(21, 4, 3) },
      { item: item(22, "show", "Playing Show"), showProgress: progress(22, 4, 4, true) },
      { item: item(23, "show", "Done Show"), showProgress: progress(23, 4, 0) },
    ],
  },
  {
    kind: "next_up",
    entries: [
      { item: item(30, "episode", "Pilot"), show: item(31, "show", "Next Show") },
      {
        item: item(32, "episode", "Second"),
        show: item(33, "show", "Resumed Show"),
        watchState: state(32, false, 9000),
      },
    ],
  },
];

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
    [`GET /v3/profiles/${uid(1)}/home`]: { rows },
    "GET /items": { items: [{ ...item(10, "movie", "Unwatched Movie"), ...timed }] },
    [`GET /profiles/${uid(1)}/watch-state`]: { items: [] },
    "GET /genres": { items: [] },
  };
  return key in routes
    ? json(routes[key])
    : new Response(JSON.stringify({ code: "not_found", message: key }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
};

const dots = (el: Element) => {
  const d = el.querySelector(".dot");
  return d ? (d.classList.contains("half") ? "half" : "full") : "none";
};

beforeEach(() => {
  document.body.replaceChildren();
  setToken("t");
});
afterEach(() => vi.useRealTimers());

describe("Home tiles", () => {
  const home = async () => {
    location.hash = "#/";
    await new Promise((r) => setTimeout(r, 0));
    const r = document.body.appendChild(document.createElement("div"));
    await boot(r, { fetch: server });
    await vi.waitFor(() => expect(r.textContent).toContain("Recently added"));
    return r;
  };
  const tile = (r: Element, name: string) =>
    [...r.querySelectorAll(".poster, .wide")].find((t) => t.textContent!.includes(name))!;

  it("carries no Movie or TV label", async () => {
    const r = await home();
    expect(r.querySelector(".poster .tag")).toBeNull();
  });

  it("marks a movie by its watch state", async () => {
    const r = await home();
    expect(dots(tile(r, "Unwatched Movie"))).toBe("full");
    expect(dots(tile(r, "Partial Movie"))).toBe("half");
    expect(dots(tile(r, "Watched Movie"))).toBe("none");
  });

  it("marks a show by its progress", async () => {
    const r = await home();
    expect(dots(tile(r, "Fresh Show"))).toBe("full");
    expect(dots(tile(r, "Started Show"))).toBe("half");
    expect(dots(tile(r, "Playing Show"))).toBe("half");
    expect(dots(tile(r, "Done Show"))).toBe("none");
  });

  it("marks a Next up episode by its watch state", async () => {
    const r = await home();
    expect(dots(tile(r, "Next Show"))).toBe("full");
    expect(dots(tile(r, "Resumed Show"))).toBe("half");
  });

  it("names a Next up episode by its own name, with its show beneath", async () => {
    const r = await home();
    const t = tile(r, "Next Show");
    expect(t.querySelector("b")!.textContent).toBe("Pilot");
    expect(t.querySelector(".sub")!.textContent).toBe("Next Show");
  });

  it("reads a movie's runtime and year the way the Movies grid does", async () => {
    const r = await home();
    const onHome = tile(r, "Unwatched Movie").querySelector(".sub")!.textContent;
    expect(onHome).toBe("1h 54m \u00b7 2026");
    location.hash = "#/movies";
    await vi.waitFor(() => expect(r.querySelector(".grid .poster .sub")).toBeTruthy());
    expect(r.querySelector(".grid .poster .sub")!.textContent).toBe(onHome);
  });
});
