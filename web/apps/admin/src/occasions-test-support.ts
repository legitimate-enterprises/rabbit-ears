// What the Occasions list and editor tests share: occasions, titles and the routes of a server
// holding them, on a fixed local day.
import { vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { page, renderAdmin, shell } from "./test-support";

export const bolder = { strength: 200, brightness: 15, sharpness: 0, reach: 100 };
export const occ = (id: number, name: string, extra: object) => ({
  id: uid(id),
  name,
  daysBefore: 0,
  daysAfter: 0,
  keywordIds: [],
  phrases: [],
  wash: bolder,
  active: true,
  ...extra,
});
export const christmas = occ(1, "Christmas", {
  month: 12,
  day: 25,
  daysBefore: 40,
  daysAfter: 5,
  keywordIds: [207317, 65],
  phrases: ["Ho, Ho, Ho!", "Merry Movies"],
  colors: ["#1f6b45", "#b3263e", "#e0b252"],
});
export const six = [
  occ(6, "Halloween", { month: 10, day: 31, daysBefore: 30, daysAfter: 1 }),
  occ(5, "Valentine's Day", { month: 2, day: 14, daysBefore: 10 }),
  occ(4, "Snow days", { month: 1, day: 15, daysBefore: 14, daysAfter: 30 }),
  occ(3, "Thanksgiving", { dates: ["2026-11-26", "2027-11-25"], daysBefore: 7, daysAfter: 1 }),
  occ(2, "New Year's Eve", { month: 12, day: 31, daysBefore: 40, daysAfter: 1 }),
  christmas,
];
export const title = (id: number, name: string, kind = "movie", year = 2020) => ({
  id: uid(id),
  posterUrl: `/api/v2/artwork/w500/${uid(id)}.jpg`,
  libraryId: uid(1),
  kind,
  parsedTitle: name.toLowerCase(),
  metadata: { provider: "tmdb", status: "matched", title: name, releaseDate: `${year}-01-01` },
  addedAt: "",
  modifiedAt: "",
});
export const member = (id: number, name: string, via = "keyword", kind = "movie", year = 2020) => ({
  item: title(id, name, kind, year),
  via,
});

/** A server's occasions and members, which a test replaces; the clock stands at Nov 22, 2026. */
export const server = {
  occasions: [] as unknown[],
  members: {} as Record<number, unknown[]>,
  extra: {} as Record<string, unknown>,
  reset() {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 22, 9, 30));
    this.occasions = six;
    this.members = { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
    this.extra = {};
  },
};

export const open = (path: string) =>
  renderAdmin(
    path,
    shell({
      "GET /occasions": () => page(server.occasions),
      ...Object.fromEntries(
        [1, 2, 3, 4, 5, 6, 7].flatMap((n) => [
          [
            `GET /occasions/${uid(n)}`,
            () => (server.occasions as { id: string }[]).find((o) => o.id === uid(n)),
          ],
          [`GET /occasions/${uid(n)}/members`, () => page(server.members[n] ?? [])],
        ]),
      ),
      ...server.extra,
    }),
  );
