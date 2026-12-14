import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, json, page, renderAdmin, shell, until } from "../test-support";

const station = (id: number, name: string, extra = {}) => ({
  id: uid(id),
  name,
  kind: "movies",
  // The deprecated ids name nobody, so the page shows the admin ones or nothing.
  ownerId: "00000000-0000-7000-8000-000000000000",
  householdId: "00000000-0000-7000-8000-000000000000",
  ownerAccountId: uid(1),
  ownerHouseholdId: uid(1),
  playlistId: uid(9),
  order: "playlist",
  visibility: "household",
  timing: "scheduled",
  days: [],
  times: [],
  onAir: { status: "off_schedule" },
  createdAt: "",
  modifiedAt: "",
  ...extra,
});
const ada = { id: uid(1), name: "Ada" };
const home = (id: number, name: string) => ({ id: uid(id), name, adultId: uid(1), createdAt: "" });

const open = (stations: unknown[], households = [home(1, "Ada’s household")], extra = {}) =>
  renderAdmin(
    "/stations",
    shell({
      "GET /admin/stations": page(stations),
      "GET /accounts": page([ada]),
      "GET /households": page(households),
      ...extra,
    }),
  );
const names = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((r) => within(r).getAllByRole("cell")[0].textContent);

beforeEach(() => void (calls.length = 0));

describe("stations", () => {
  it("lists every station with its owner, household, rating and a Server wide switch", async () => {
    open(
      [
        station(4, "The Big Screen", { rating: "PG-13" }),
        station(5, "Kitchen Radio", { kind: "music", visibility: "server" }),
      ],
      undefined,
      {
        [`PUT /admin/stations/${uid(4)}/server-wide`]: station(4, "The Big Screen", {
          visibility: "server",
        }),
      },
    );
    await screen.findByRole("heading", { name: "Stations" });
    expect(screen.getByText("2 stations · 1 server wide")).toBeTruthy();
    const cells = (r: HTMLElement) =>
      within(r)
        .getAllByRole("cell")
        .map((c) => c.textContent);
    const [big, radio] = screen.getAllByRole("row").slice(1);
    expect(cells(big).slice(0, 6)).toEqual([
      "The Big Screen",
      "Movies",
      "Ada",
      "Ada’s household",
      "PG-13",
      "Household",
    ]);
    expect(cells(radio)[4]).toBe("None");
    const sw = screen.getByRole<HTMLInputElement>("switch", {
      name: "Server wide: The Big Screen",
    });
    expect(sw.checked).toBe(false);
    expect(
      screen.getByRole<HTMLInputElement>("switch", { name: "Server wide: Kitchen Radio" }).checked,
    ).toBe(true);
    await userEvent.click(sw);
    await until(() => sw.checked);
    expect(calls.find((c) => c.key === `PUT /admin/stations/${uid(4)}/server-wide`)?.body).toEqual({
      serverWide: true,
    });
    await screen.findByText("2 stations · 2 server wide");
    expect(within(big).getByText("Server")).toBeTruthy();
  });

  it("puts a switch back and says why when the server refuses it", async () => {
    open([station(4, "Beta")], undefined, {
      [`PUT /admin/stations/${uid(4)}/server-wide`]: () =>
        json({ code: "conflict", message: "no can do" }, 409),
    });
    const sw = await screen.findByRole<HTMLInputElement>("switch", { name: "Server wide: Beta" });
    await userEvent.click(sw);
    expect((await screen.findByText("no can do")).getAttribute("role")).toBe("alert");
    expect(sw.checked).toBe(false);
  });

  it("sorts by any header and narrows to the household the picker chooses", async () => {
    open(
      [
        station(4, "Beta", { rating: "R" }),
        station(5, "Alpha", { rating: "G", ownerHouseholdId: uid(2) }),
        station(6, "Gamma", { rating: "PG", visibility: "server" }),
      ],
      [home(1, "Ada’s household"), home(2, "Mark’s household")],
    );
    await screen.findByRole("heading", { name: "Stations" });
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Station",
      "Type",
      "Owner",
      "Household",
      "Rating",
      "Visibility",
      "Server wide",
    ]);
    const sort = (n: string) => userEvent.click(screen.getByRole("button", { name: n }));
    await sort("Station");
    expect(names()).toEqual(["Alpha", "Beta", "Gamma"]);
    await sort("Rating");
    expect(names()).toEqual(["Alpha", "Gamma", "Beta"]);
    await sort("Server wide");
    expect(names()).toEqual(["Beta", "Alpha", "Gamma"]);
    const pick = screen.getByRole("combobox", { name: "Household" });
    await userEvent.selectOptions(pick, "Mark’s household");
    expect(names()).toEqual(["Alpha"]);
    await userEvent.selectOptions(pick, "All households");
    expect(names()).toHaveLength(3);
  });

  it("offers no household picker with one household, and says when there are no stations", async () => {
    open([]);
    await screen.findByText("No stations yet.");
    expect(screen.queryByRole("combobox", { name: "Household" })).toBeNull();
    expect(screen.getByText("0 stations · 0 server wide")).toBeTruthy();
  });
});
