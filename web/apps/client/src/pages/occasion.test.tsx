// The client's exemplar page: a suspense query, tiles with watch dots, and live refresh.
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { washBackground } from "@rabbit-ears/core/wash";
import { AGGREGATE_MS, invalidateFor } from "../live";
import { calls, item, page, renderApp, shell } from "../test-support";

const occasion = (colors?: string[], active = true) => ({
  id: uid(7),
  name: "Christmas",
  month: 12,
  day: 25,
  active,
  daysBefore: 30,
  daysAfter: 5,
  keywordIds: [],
  phrases: ["Ho, Ho, Ho!"],
  wash: { strength: 300, brightness: 20, sharpness: 10, reach: 120 },
  ...(colors ? { colors } : {}),
});

const elf = item(70, "movie", { parsedTitle: "Elf" });
const krampus = item(71, "movie", { parsedTitle: "Krampus" });
const states = (watched: boolean) => page([{ itemId: uid(70), watched, positionMs: 0 }]);

const open = (o = occasion(), extra = {}) =>
  renderApp(
    `/occasion/${uid(7)}`,
    shell({
      [`GET /occasions/${uid(7)}`]: o,
      "GET /items": (_: unknown, u: URL) =>
        u.searchParams.get("offset") === "200"
          ? page([krampus])
          : { items: [elf], nextOffset: 200 },
      [`GET /profiles/${uid(1)}/watch-state`]: states(false),
      ...extra,
    }),
  );

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("occasion page", () => {
  it("is titled with the name and lists every member, page after page", async () => {
    open();
    expect(await screen.findByRole("heading", { level: 1, name: "Christmas" })).toBeTruthy();
    const grid = screen.getByRole("region", { name: "Christmas" });
    expect(
      within(grid)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href")),
    ).toEqual([`/movie/${uid(70)}`, `/movie/${uid(71)}`]);
    expect(screen.getByText("2 titles")).toBeTruthy();
    expect(calls.map((c) => c.key + c.query)).toContain(
      `GET /items?occasionId=${uid(7)}&limit=200&offset=0`,
    );
  });

  it("marks unwatched members, and clears a mark when a watch event says it changed", async () => {
    let watched = false;
    const { client } = open(occasion(), {
      [`GET /profiles/${uid(1)}/watch-state`]: () => states(watched),
    });
    const tile = await screen.findByRole("link", { name: /Elf/ });
    expect(within(tile).getByRole("img", { name: "Unwatched", hidden: true })).toBeTruthy();
    watched = true;
    // The marks are read again at most once a minute: this change comes a minute after the read.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + AGGREGATE_MS);
    await act(() => invalidateFor(client, [{ kind: "watch_state" } as never]));
    vi.useRealTimers();
    await waitFor(() =>
      expect(within(tile).queryByRole("img", { name: "Unwatched", hidden: true })).toBeNull(),
    );
  });

  it("washes the page in the occasion's three colors as its wash says", async () => {
    const o = occasion(["#1F6B45", "#B3263E", "#E0B252"]);
    const { container } = open(o);
    await screen.findByRole("heading", { level: 1, name: "Christmas" });
    const wash = container.querySelector<HTMLElement>(".wash")!;
    expect(wash.getAttribute("aria-hidden")).toBe("true");
    expect(wash.style.getPropertyValue("--wash")).toBe(washBackground(o.colors, o.wash));
  });

  it("keeps the plain background without colors", async () => {
    const { container } = open();
    await screen.findByRole("heading", { level: 1, name: "Christmas" });
    expect(container.querySelector(".wash")).toBeNull();
  });

  it("shows nothing of one turned off, as an admin may still read it", async () => {
    const { container } = open(occasion(["#1F6B45", "#B3263E", "#E0B252"], false));
    expect((await screen.findByRole("alert")).textContent).toBe("Not found");
    expect(container.querySelector("h1")).toBeNull();
    expect(container.querySelector(".wash")).toBeNull();
  });
});
