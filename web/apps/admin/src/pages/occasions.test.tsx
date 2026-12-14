// The Occasions list over a mocked API, on a fixed local day.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { json, calls, until } from "../test-support";
import { christmas, member, occ, open, server, six } from "../occasions-test-support";

const rowsText = () =>
  [...document.querySelectorAll("tbody tr")].map((tr) =>
    [...tr.querySelectorAll("td")].map((td) => td.textContent),
  );
const names = () =>
  [...document.querySelectorAll("tbody tr")].map((tr) => tr.querySelector("b")!.textContent);
const sortBy = (n: string) =>
  userEvent.click(within(document.querySelector("thead")!).getByRole("button", { name: n }));
const sw = (name: string) =>
  screen.findByRole<HTMLInputElement>("switch", { name: `${name} active` });

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  server.reset();
});
afterEach(() => vi.useRealTimers());

describe("occasions list", () => {
  it("sits after Stations in the nav and titles the window", async () => {
    open("/occasions");
    await screen.findByRole("heading", { name: "Occasions" });
    const nav = within(screen.getByRole("navigation", { name: "Admin" }))
      .getAllByRole("link")
      .map((a) => a.textContent);
    expect(nav.indexOf("Occasions")).toBe(nav.indexOf("Stations") + 1);
    await until(() => document.title === "Occasions - Den Admin");
  });

  it("lists those in season first, then by next start, each with its window and count", async () => {
    server.members[1] = Array.from({ length: 3 }, (_, i) => member(10 + i, `Film ${i}`));
    server.members[6] = [member(20, "Carved")];
    open("/occasions");
    await screen.findByRole("heading", { name: "Occasions" });
    await screen.findByText("6 occasions · 3 in season today, Sun, Nov 22");
    const rows = rowsText();
    expect(rows.map((r) => r[0])).toEqual([
      "Christmas",
      "Thanksgiving",
      "New Year's Eve",
      "Snow days",
      "Valentine's Day",
      "Halloween",
    ]);
    expect(rows[0]).toEqual([
      "Christmas",
      "Fri, Dec 25 (40 days before + 5 days after)Nov 15 – Dec 30",
      "3",
      "In season",
      "",
      "Edit",
    ]);
    expect(rows[1][1]).toBe("Thu, Nov 26 (7 days before + 1 day after)Nov 19 – Nov 27");
    expect(rows[3].slice(1)).toEqual([
      "Fri, Jan 15 (14 days before + 30 days after)Jan 1 – Feb 14",
      "0",
      "Starts Jan 1",
      "",
      "Edit",
    ]);
    expect(rows[4][3]).toBe("Starts Feb 4");
    expect(rows[5][3]).toBe("Starts Oct 1");
    expect(rows[5][2]).toBe("1");
    const swatches = (row: number) =>
      [
        ...document.querySelectorAll("tbody tr")[row].querySelectorAll<HTMLElement>(".swatches i"),
      ].map((i) => i.style.background);
    expect(swatches(0)).toEqual(["rgb(31, 107, 69)", "rgb(179, 38, 62)", "rgb(224, 178, 82)"]);
    expect(swatches(1)).toEqual([]);
    expect(screen.getByRole("link", { name: "Edit Christmas" }).getAttribute("href")).toBe(
      `/admin/occasions/${uid(1)}`,
    );
    expect(screen.getByRole("link", { name: "Add occasion" }).getAttribute("href")).toBe(
      "/admin/occasions/new",
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("region", { name: "Every occasion" })).getByRole("heading")
          .textContent,
      ).toBe("Every occasion6"),
    );
  });

  it("sorts by a clicked header: When by next date, Titles by number, Active by state", async () => {
    server.members[1] = Array.from({ length: 3 }, (_, i) => member(10 + i, `Film ${i}`));
    server.members[6] = [member(20, "Carved")];
    server.occasions = [...six.slice(0, 5), { ...christmas, active: false }];
    open("/occasions");
    await screen.findByRole("table");
    await sortBy("Name");
    expect(names()).toEqual([
      "Christmas",
      "Halloween",
      "New Year's Eve",
      "Snow days",
      "Thanksgiving",
      "Valentine's Day",
    ]);
    await sortBy("Titles");
    expect(names()[5]).toBe("Christmas");
    expect(names()[4]).toBe("Halloween");
    await sortBy("When");
    expect(names()).toEqual([
      "Thanksgiving",
      "Christmas",
      "New Year's Eve",
      "Snow days",
      "Valentine's Day",
      "Halloween",
    ]);
    await sortBy("Active");
    expect(names()[0]).toBe("Christmas");
    await sortBy("Today");
    expect(names()[5]).toBe("Christmas");
  });

  it("counts every page of members", async () => {
    server.extra[`GET /occasions/${uid(1)}/members`] = (_: unknown, url: URL) =>
      url.searchParams.get("offset") === "0"
        ? { items: [member(1, "A"), member(2, "B")], nextOffset: 2 }
        : { items: [member(3, "C")] };
    open("/occasions");
    await screen.findByRole("table");
    expect(rowsText()[0][2]).toBe("3");
  });

  it("names the next date of an occasion with none this year", async () => {
    server.occasions = [occ(7, "Spring", { dates: ["2027-03-28"], daysBefore: 7 })];
    open("/occasions");
    await screen.findByRole("table");
    const cells = [...document.querySelectorAll("tbody td")].map((td) => td.textContent);
    expect(cells[1]).toBe("Sun, Mar 28 (7 days before + 0 days after)Mar 21 – Mar 28");
    expect(cells[3]).toBe("Starts Mar 21");
  });

  it("says so when an occasion has no date to come", async () => {
    server.occasions = [occ(7, "Lost", { dates: ["2025-04-20"] })];
    open("/occasions");
    await screen.findByRole("table");
    const cells = [...document.querySelectorAll("tbody td")].map((td) => td.textContent);
    expect(cells[1]).toBe("No date for 2026");
    expect(cells[3]).toBe("No date for 2026");
  });

  it("lists every occasion, an inactive one dimmed and labeled Off", async () => {
    server.occasions = [...six.slice(0, 5), { ...christmas, active: false }];
    open("/occasions");
    const off = (await sw("Christmas")).closest("tr")!;
    expect(off.classList.contains("off")).toBe(true);
    expect(off.querySelectorAll("td")[3].textContent).toBe("Off");
    expect((await sw("Christmas")).checked).toBe(false);
    expect((await sw("Halloween")).closest("tr")!.classList.contains("off")).toBe(false);
    expect(screen.getByText("6 occasions · 2 in season today, Sun, Nov 22")).toBeTruthy();
    expect(document.querySelectorAll("tbody tr")).toHaveLength(6);
  });

  it("turns an occasion off and on with its switch, keeping all else and its place", async () => {
    server.extra[`PUT /occasions/${uid(1)}`] = (b: object) => ({ ...christmas, ...b });
    open("/occasions");
    const s = await sw("Christmas");
    expect(s.type).toBe("checkbox");
    expect(s.getAttribute("role")).toBe("switch");
    expect(s.checked).toBe(true);
    await userEvent.click(s);
    await until(() => calls.some((c) => c.key === `PUT /occasions/${uid(1)}`));
    expect(calls.find((c) => c.key === `PUT /occasions/${uid(1)}`)!.body).toEqual({
      name: "Christmas",
      month: 12,
      day: 25,
      daysBefore: 40,
      daysAfter: 5,
      keywordIds: [207317, 65],
      active: false,
    });
    await until(() => s.closest("tr")!.classList.contains("off"));
    expect(s.closest("tr")!.querySelectorAll("td")[3].textContent).toBe("Off");
    expect(screen.getByText("6 occasions · 2 in season today, Sun, Nov 22")).toBeTruthy();
    // Its row stays where it was read.
    expect(names()[0]).toBe("Christmas");
    calls.length = 0;
    await userEvent.click(s);
    await until(() => calls.some((c) => c.key === `PUT /occasions/${uid(1)}`));
    expect(calls.find((c) => c.key === `PUT /occasions/${uid(1)}`)!.body).toMatchObject({
      active: true,
    });
    await until(() => !s.closest("tr")!.classList.contains("off"));
    expect(s.closest("tr")!.querySelectorAll("td")[3].textContent).toBe("In season");
  });

  it("flips a refused switch back and says why", async () => {
    server.extra[`PUT /occasions/${uid(1)}`] = () =>
      json({ code: "bad_request", message: "nope" }, 400);
    open("/occasions");
    const s = await sw("Christmas");
    await userEvent.click(s);
    expect((await screen.findByRole("alert")).textContent).toBe("nope");
    expect(s.checked).toBe(true);
    expect(s.closest("tr")!.classList.contains("off")).toBe(false);
  });

  it("shows an empty state", async () => {
    server.occasions = [];
    open("/occasions");
    expect(await screen.findByText("No occasions yet.")).toBeTruthy();
    expect(
      screen.getByText("Add one to show seasonal titles on Home while it is in season."),
    ).toBeTruthy();
    expect(document.querySelector("table")).toBeNull();
  });
});
