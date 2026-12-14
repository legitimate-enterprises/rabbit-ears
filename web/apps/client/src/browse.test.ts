import { describe, expect, it } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { arrange, statsOf } from "./browse";
import type { State } from "./components/controls";
import { item } from "./test-support";

const none: State = { on: new Set(), sort: "Recently added" };
const m = (id: number, extra = {}) => item(id, "movie", extra) as ReturnType<typeof item> & never;
const stat = (list: ReturnType<typeof m>[], ws = new Map()) =>
  statsOf(false, list as never, undefined, ws);

describe("statsOf", () => {
  it("takes a movie's from its own watch state", () => {
    const list = [m(1), m(2), m(3)];
    const ws = new Map([
      [uid(2), { itemId: uid(2), watched: true, positionMs: 0 }],
      [
        uid(3),
        { itemId: uid(3), watched: false, positionMs: 5, lastPlayedAt: "2026-01-02T00:00:00Z" },
      ],
    ]);
    const s = stat(list, ws as never);
    expect([1, 2, 3].map((n) => [s.get(uid(n))!.unwatched, s.get(uid(n))!.started])).toEqual([
      [1, false],
      [0, false],
      [1, true],
    ]);
    expect(s.get(uid(3))!.played).toBe(Date.parse("2026-01-02T00:00:00Z"));
    expect(s.get(uid(1))!.played).toBe(0);
  });

  it("takes a show's from its progress, and leaves a show the progress omits as all watched", () => {
    const shows = [item(1, "show"), item(2, "show")];
    const progress = new Map([
      [
        uid(1),
        {
          showId: uid(1),
          seasons: 3,
          episodes: 9,
          unwatched: 4,
          inProgress: true,
          lastPlayedAt: "2026-02-01T00:00:00Z",
        },
      ],
    ]);
    const s = statsOf(true, shows as never, progress as never, undefined);
    expect(s.get(uid(1))).toEqual({
      unwatched: 4,
      started: true,
      seasons: 3,
      played: Date.parse("2026-02-01T00:00:00Z"),
    });
    expect(s.get(uid(2))).toEqual({ unwatched: 0, started: false, seasons: 0, played: 0 });
  });
});

describe("arrange", () => {
  const list = [
    m(1, {
      parsedTitle: "b",
      sortTitle: "B",
      parsedYear: 2000,
      addedAt: "2026-01-01T00:00:00Z",
      shownAudience: "kids",
    }),
    m(2, {
      parsedTitle: "a",
      sortTitle: "A",
      parsedYear: 2010,
      addedAt: "2026-01-03T00:00:00Z",
      shownAudience: "adults",
    }),
    m(3, {
      parsedTitle: "c",
      parsedYear: 1990,
      addedAt: "2026-01-02T00:00:00Z",
      shownAudience: "kids",
    }),
  ];
  const stats = new Map([
    [uid(1), { unwatched: 1, started: true, seasons: 0, played: 5 }],
    [uid(2), { unwatched: 0, started: false, seasons: 0, played: 9 }],
    [uid(3), { unwatched: 1, started: false, seasons: 0, played: 0 }],
  ]);
  const ids = (s: Partial<State>, starred?: Set<string>, genre?: Set<string>) =>
    arrange(list as never, stats, { ...none, ...s }, starred, genre).map((i) =>
      Number(BigInt("0x" + i.id.slice(-12))),
    );

  it("orders by what each sort names, newest added first by default", () => {
    expect(ids({})).toEqual([2, 3, 1]);
    expect(ids({ sort: "Title" })).toEqual([2, 1, 3]);
    expect(ids({ sort: "Released" })).toEqual([2, 1, 3]);
    expect(ids({ sort: "Last watched" })).toEqual([2, 1, 3]);
  });

  it("keeps what every filter on keeps", () => {
    expect(ids({ on: new Set(["unwatched"]) })).toEqual([3, 1]);
    expect(ids({ on: new Set(["inProgress"]) })).toEqual([1]);
    expect(ids({ on: new Set(["unwatched", "inProgress"]) })).toEqual([1]);
    expect(ids({ on: new Set(["favorites"]) }, new Set([uid(2), uid(3)]))).toEqual([2, 3]);
    expect(ids({ pick2: "kids" })).toEqual([3, 1]);
    expect(ids({ pick: "g" }, undefined, new Set([uid(1), uid(2)]))).toEqual([2, 1]);
    expect(ids({ pick: "g", pick2: "kids" }, undefined, new Set([uid(1), uid(2)]))).toEqual([1]);
  });

  it("keeps nothing for Favorites or a genre whose ids are not known", () => {
    expect(ids({ on: new Set(["favorites"]) })).toEqual([]);
    expect(ids({ pick: "g" })).toEqual([]);
  });
});
