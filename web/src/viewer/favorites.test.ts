// Favorites: the star on detail pages and the Favorites filter, against a
// mocked API.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../shared/api";
import { boot } from "../app";
import { at, calls, mockFetch, none, root, tag, tags, until } from "../shared/testSupport";
import { uid } from "../api/uid";
import type { Ctx } from "./data";
import { starFrom } from "./favorites";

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
const me = (active = 1) => ({
  device: { id: uid(1) },
  account: acct(1, "Helga"),
  activeProfileId: uid(active),
  household: { id: uid(1), name: "Helga", adultId: uid(1), createdAt: ts },
  profiles: [acct(1, "Helga"), acct(2, "Jason", "kid")],
});
const page = (items: unknown[]) => ({ items });
const item = (id: number, kind: string, extra = {}) => ({
  id: uid(id),
  libraryId: uid(1),
  kind,
  parsedTitle: `T${id}`,
  addedAt: `2026-01-0${id % 9}T00:00:00Z`,
  modifiedAt: ts,
  ...extra,
});
const fav = (id: number, kind: string, createdAt = ts) => ({ itemId: uid(id), kind, createdAt });
const FAVS = `/profiles/${uid(1)}/favorites`;
const text = (els: Iterable<Element>) => [...els].map((e) => e.textContent);

const dune = item(10, "movie", { metadata: { status: "matched", title: "Dune" } });
const heat = item(11, "movie", { metadata: { status: "matched", title: "Heat" } });
const routes = (favs: unknown[], extra = {}) => ({
  "GET /health": { status: "ok", version: "1.0.0", setupRequired: false },
  "GET /me": me(),
  [`GET /profiles/${uid(1)}/watch-state`]: page([]),
  [`GET /items/${dune.id}`]: dune,
  [`GET /items/${heat.id}`]: heat,
  [`GET /items/${dune.id}/credits`]: { cast: [], crew: [] },
  "GET /media-files": page([]),
  "GET /genres": page([]),
  "GET /items": (_: unknown, u: URL) =>
    page(u.searchParams.get("kind") === "movie" ? [dune, heat] : []),
  [`GET ${FAVS}`]: (_: unknown, u: URL) => {
    const k = u.searchParams.get("kind");
    return page((favs as { kind: string }[]).filter((f) => !k || f.kind === k));
  },
  [`PUT ${FAVS}/${dune.id}`]: none,
  [`DELETE ${FAVS}/${dune.id}`]: none,
  ...extra,
});

beforeEach(async () => {
  window.onhashchange = null;
  calls.length = 0;
  document.body.replaceChildren();
  localStorage.clear();
  setToken("tok");
  history.replaceState(null, "", "/");
  location.hash = "";
  await new Promise((r) => setTimeout(r, 0));
});

describe("the star on a detail page", () => {
  const star = (r: HTMLElement) =>
    r.querySelector<HTMLButtonElement>(".actions button[aria-label=Favorite]")!;

  it("toggles a movie on with a PUT and off with a DELETE, pressed as it goes", async () => {
    await at(`#/movie/${dune.id}`);
    const r = root();
    await boot(r, { fetch: mockFetch(routes([])) });
    await until(() => star(r) && !star(r).disabled);
    expect(star(r).getAttribute("aria-pressed")).toBe("false");
    star(r).click();
    await until(() => star(r).getAttribute("aria-pressed") === "true");
    expect(calls.some((c) => c.key === `PUT ${FAVS}/${dune.id}`)).toBe(true);
    star(r).click();
    await until(() => star(r).getAttribute("aria-pressed") === "false");
    expect(calls.some((c) => c.key === `DELETE ${FAVS}/${dune.id}`)).toBe(true);
  });

  it("starts pressed for a favorite, and the More menu has no favorites row", async () => {
    await at(`#/movie/${dune.id}`);
    const r = root();
    await boot(r, { fetch: mockFetch(routes([fav(10, "movie")])) });
    await until(() => star(r)?.getAttribute("aria-pressed") === "true");
    const more = r.querySelector<HTMLElement>("[role=menu][aria-label=More]")!;
    expect(text(more.querySelectorAll("[role^=menuitem]")).join()).not.toMatch(/Favorite/);
    expect(calls.find((c) => c.key === `GET ${FAVS}`)!.query).toContain("kind=movie");
  });

  it("stays unpressed for a favorite of another item", async () => {
    await at(`#/movie/${dune.id}`);
    const r = root();
    await boot(r, { fetch: mockFetch(routes([fav(11, "movie")])) });
    await until(() => star(r) && !star(r).disabled);
    expect(star(r).getAttribute("aria-pressed")).toBe("false");
  });
});

describe("the Favorites filter", () => {
  it("sits after In progress on Movies and combines with Unwatched", async () => {
    await at("#/movies");
    const r = root();
    await boot(r, {
      fetch: mockFetch(
        routes([fav(11, "movie"), fav(10, "movie")], {
          [`GET /profiles/${uid(1)}/watch-state`]: page([
            { itemId: dune.id, positionMs: 0, watched: true, playCount: 1, changedAt: ts },
          ]),
        }),
      ),
    });
    await until(() => r.querySelector(".grid a"));
    expect(text(tags(r))).toEqual(["Unwatched", "In progress", "Favorites"]);
    expect(calls.some((c) => c.key === `GET ${FAVS}`)).toBe(false);
    tag(r, "Favorites").click();
    await until(() => calls.some((c) => c.key === `GET ${FAVS}`));
    expect(text(r.querySelectorAll(".grid b"))).toEqual(["Heat", "Dune"]);
    expect(calls.find((c) => c.key === `GET ${FAVS}`)!.query).toContain("kind=movie");
    tag(r, "Unwatched").click();
    await until(() => text(r.querySelectorAll(".grid b")).join() === "Heat");
    expect(location.hash).toBe("#/movies?favorites=1&unwatched=1");
  });

  it("keeps a show out for a favorite episode of it", async () => {
    const show = item(40, "show", { metadata: { status: "matched", title: "Archer" } });
    await at("#/tv?favorites=1");
    const r = root();
    await boot(r, {
      fetch: mockFetch(
        routes([fav(41, "episode")], {
          [`GET /profiles/${uid(1)}/show-progress`]: page([]),
          "GET /items": (_: unknown, u: URL) =>
            page(u.searchParams.get("kind") === "show" ? [show] : []),
        }),
      ),
    });
    await until(() => r.querySelector("section[aria-label=Shows] p.sub"));
    expect(r.querySelector("section[aria-label=Shows]")!.textContent).toBe("No shows match.");
  });
});

describe("the old Favorites page", () => {
  it("is gone from the navigation, and a link to it lands on Home", async () => {
    await at("#/favorites");
    const r = root();
    await boot(r, { fetch: mockFetch(routes([fav(10, "movie")])) });
    await until(() => location.hash === "#/");
    await until(() => r.querySelector("nav [aria-current=page]"));
    expect(r.querySelector("nav [aria-current=page]")!.textContent).toBe("Home");
    expect(text(r.querySelectorAll("header nav a"))).not.toContain("Favorites");
  });
});

describe("starFrom", () => {
  it("shows the state it is given, enabled, and toggles without reading favorites", async () => {
    const answer = async () => ({ response: new Response(null, { status: 204 }) });
    const api = { GET: vi.fn(), PUT: vi.fn(answer), DELETE: vi.fn(answer) };
    const ctx = { profile: { id: uid(1) }, api } as unknown as Ctx;
    const on = starFrom(ctx, "song", uid(5), true);
    const off = starFrom(ctx, "song", uid(6), false);
    expect([on, off].map((b) => [b.disabled, b.getAttribute("aria-pressed")])).toEqual([
      [false, "true"],
      [false, "false"],
    ]);
    on.click();
    await vi.waitFor(() => expect(on.getAttribute("aria-pressed")).toBe("false"));
    off.click();
    await vi.waitFor(() => expect(off.getAttribute("aria-pressed")).toBe("true"));
    expect(api.DELETE).toHaveBeenCalledWith("/profiles/{profileId}/favorites/{itemId}", {
      params: { path: { profileId: uid(1), itemId: uid(5) } },
    });
    expect(api.PUT).toHaveBeenCalledWith("/profiles/{profileId}/favorites/{itemId}", {
      params: { path: { profileId: uid(1), itemId: uid(6) } },
    });
    expect(api.GET).not.toHaveBeenCalled();
  });
});
