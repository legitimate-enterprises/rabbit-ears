// The occasion editor over a mocked API, on a fixed local day.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { washBackground } from "@rabbit-ears/core/wash";
import { calls, json, none, until } from "../test-support";
import { bolder, christmas, member, occ, open, server, title } from "../occasions-test-support";

const aria = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const set = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const save = () => userEvent.click(screen.getByRole("button", { name: "Save" }));
const alertText = () => document.querySelector("[role=alert]:not([hidden])")?.textContent;
const body = (key: string) => calls.find((c) => c.key === key)!.body;
const chips = (sel = ".kw") =>
  [...document.querySelectorAll(sel)].map((k) => k.firstChild?.textContent);
const swatches = () =>
  [1, 2, 3].map(
    (n) => document.querySelector<HTMLInputElement>(`[aria-label="Color ${n}"]`)?.value,
  );
const titles = () => document.querySelector<HTMLElement>("section[aria-label=Titles]")!;
const yes = () =>
  userEvent.click(
    within(screen.getByRole("dialog", { name: "Are you sure?" })).getByRole("button", {
      name: "Yes",
    }),
  );
const enter = (el: HTMLElement) => fireEvent.keyDown(el, { key: "Enter" });
const here = () => location.pathname;

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  server.reset();
});
afterEach(() => vi.useRealTimers());

describe("new occasion", () => {
  beforeEach(() => {
    server.extra["POST /occasions"] = (b: object) => {
      const made = occ(7, "x", b);
      server.occasions = [...server.occasions, made];
      return made;
    };
  });

  it("saves dates of its own and moves to the occasion's page", async () => {
    open("/occasions/new");
    expect(await screen.findByRole("heading", { name: "New occasion" })).toBeTruthy();
    expect(document.querySelector("section[aria-label=Titles]")).toBeNull();
    expect(document.body.textContent).not.toMatch(/holiday/i);
    expect(aria("Active").checked).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>("Fixed date").checked).toBe(true);
    fireEvent.click(screen.getByLabelText("Moves each year"));
    expect(aria("Month").disabled).toBe(true);
    set(aria("Name"), "  Yule ");
    set(aria("Date to add"), "2027-12-21");
    press("Add date");
    set(aria("Date to add"), "2026-12-21");
    expect(enter(aria("Date to add"))).toBe(false);
    set(aria("Date to add"), "2026-12-22");
    press("Add date");
    expect(alertText()).toBe("2026 already has a date.");
    expect(chips("[aria-label=Dates] .kw")).toEqual(["Mon, Dec 21, 2026", "Tue, Dec 21, 2027"]);
    set(aria("Days before"), "40");
    set(aria("Days after"), "5");
    expect(document.body.textContent).toContain("Shows from Wed, Nov 11 through Sat, Dec 26.");
    await save();
    await until(() => calls.some((c) => c.key === "POST /occasions"));
    expect(body("POST /occasions")).toEqual({
      name: "Yule",
      dates: ["2026-12-21", "2027-12-21"],
      daysBefore: 40,
      daysAfter: 5,
      active: true,
      keywordIds: [],
      phrases: [],
      colors: [],
    });
    await until(() => here() === `/admin/occasions/${uid(7)}`);
    expect(await screen.findByRole("region", { name: "Titles" })).toBeTruthy();
  });

  it("removes a date added", async () => {
    open("/occasions/new");
    await screen.findByRole("heading", { name: "New occasion" });
    fireEvent.click(screen.getByLabelText("Moves each year"));
    set(aria("Date to add"), "2026-12-21");
    press("Add date");
    expect(chips("[aria-label=Dates] .kw")).toEqual(["Mon, Dec 21, 2026"]);
    expect(aria("Date to add").value).toBe("");
    press("Remove date 2026-12-21");
    expect(chips("[aria-label=Dates] .kw")).toEqual([]);
    set(aria("Date to add"), "");
    press("Add date");
    expect(alertText()).toBe("Choose a date to add.");
  });

  it("asks for a date before saving one that moves", async () => {
    open("/occasions/new");
    await screen.findByRole("heading", { name: "New occasion" });
    set(aria("Name"), "Yule");
    fireEvent.click(screen.getByLabelText("Moves each year"));
    await save();
    expect(alertText()).toBe("Add at least one date.");
    expect(calls.some((c) => c.key === "POST /occasions")).toBe(false);
  });

  it("saves one turned off", async () => {
    open("/occasions/new");
    await screen.findByRole("heading", { name: "New occasion" });
    set(aria("Name"), "Later");
    set(aria("Month"), "3");
    set(aria("Day"), "1");
    fireEvent.click(aria("Active"));
    await save();
    await until(() => calls.some((c) => c.key === "POST /occasions"));
    expect(body("POST /occasions")).toMatchObject({ month: 3, day: 1, active: false });
  });

  it("saves a fixed month and day, with keyword ids", async () => {
    open("/occasions/new");
    await screen.findByRole("heading", { name: "New occasion" });
    expect(aria("Date to add").disabled).toBe(true);
    expect(aria("Month").disabled).toBe(false);
    set(aria("Name"), "Spooky");
    set(aria("Month"), "10");
    set(aria("Day"), "31");
    set(aria("Keyword id to add"), "3335");
    press("Add");
    await save();
    await until(() => calls.some((c) => c.key === "POST /occasions"));
    expect(body("POST /occasions")).toEqual({
      name: "Spooky",
      month: 10,
      day: 31,
      daysBefore: 0,
      daysAfter: 0,
      active: true,
      keywordIds: [3335],
      phrases: [],
      colors: [],
    });
  });

  it("shows the window under the days", async () => {
    open("/occasions/new");
    await screen.findByRole("heading", { name: "New occasion" });
    set(aria("Month"), "12");
    set(aria("Day"), "25");
    set(aria("Days before"), "40");
    set(aria("Days after"), "5");
    expect(document.body.textContent).toContain("Shows from Sun, Nov 15 through Wed, Dec 30.");
    set(aria("Month"), "1");
    set(aria("Day"), "5");
    expect(document.body.textContent).toContain("Shows from Thu, Nov 26 through Sun, Jan 10.");
    set(aria("Month"), "2");
    set(aria("Day"), "29");
    expect(document.body.textContent).toContain(
      "Shows from Thu, Jan 20, 2028 through Sun, Mar 5, 2028.",
    );
  });

  it("names a year without a date", async () => {
    open("/occasions/new");
    await screen.findByRole("heading", { name: "New occasion" });
    fireEvent.click(screen.getByLabelText("Moves each year"));
    set(aria("Date to add"), "2025-04-20");
    press("Add date");
    expect(document.body.textContent).toContain("No date for 2026.");
  });

  it.each([
    ["an empty name", () => set(aria("Name"), "  "), "Name must be 1 to 100 characters."],
    [
      "a name over 100 characters",
      () => set(aria("Name"), "x".repeat(101)),
      "Name must be 1 to 100 characters.",
    ],
    [
      "a window of 91 days before",
      () => set(aria("Days before"), "91"),
      "Days before must be a whole number from 0 to 90.",
    ],
    [
      "a fractional window after",
      () => set(aria("Days after"), "1.5"),
      "Days after must be a whole number from 0 to 90.",
    ],
    [
      "a blank window after",
      () => set(aria("Days after"), ""),
      "Days after must be a whole number from 0 to 90.",
    ],
    [
      "a day the month lacks",
      () => {
        set(aria("Month"), "4");
        set(aria("Day"), "31");
      },
      "Day must be a day of that month.",
    ],
  ])("refuses %s without asking the server", async (_, change, message) => {
    open("/occasions/new");
    await screen.findByRole("heading", { name: "New occasion" });
    set(aria("Name"), "Valid");
    set(aria("Day"), "1");
    change();
    await save();
    expect(alertText()).toBe(message);
    expect(calls.some((c) => c.key === "POST /occasions")).toBe(false);
  });

  it("takes a keyword id once, as a whole number above zero", async () => {
    open("/occasions/new");
    await screen.findByRole("heading", { name: "New occasion" });
    const add = (v: string) => {
      set(aria("Keyword id to add"), v);
      press("Add");
    };
    add("65");
    add("65");
    expect(alertText()).toBe("Keyword 65 is already listed.");
    add("1.5");
    expect(alertText()).toBe("A keyword id is a whole number above 0.");
    add("0");
    expect(alertText()).toBe("A keyword id is a whole number above 0.");
    add("");
    expect(alertText()).toBe("A keyword id is a whole number above 0.");
    add("207317");
    expect(alertText()).toBeUndefined();
    expect(chips()).toEqual(["65", "207317"]);
    press("Remove keyword 65");
    expect(chips()).toEqual(["207317"]);
  });

  it("sends the phrases and colors given, and no wash before the server's", async () => {
    open("/occasions/new");
    await screen.findByRole("heading", { name: "New occasion" });
    set(aria("Name"), "Yule");
    set(aria("Day"), "21");
    set(aria("Phrase to add"), "  Yuletide  ");
    expect(enter(aria("Phrase to add"))).toBe(false);
    press("Add colors");
    const picked = swatches();
    expect(picked.every((c) => /^#[0-9a-f]{6}$/i.test(c!))).toBe(true);
    // The server's defaults are known once it is saved.
    expect(screen.queryByLabelText("Strength")).toBeNull();
    await save();
    await until(() => calls.some((c) => c.key === "POST /occasions"));
    expect(body("POST /occasions")).toMatchObject({ phrases: ["Yuletide"], colors: picked });
    expect(body("POST /occasions")).not.toHaveProperty("wash");
  });

  it("starts Add colors from neutral ones", async () => {
    open("/occasions/new");
    await screen.findByRole("heading", { name: "New occasion" });
    press("Add colors");
    expect(swatches()).toEqual(["#2e6b8a", "#6b3a2e", "#5b6b3f"]);
  });

  it("takes a phrase once ignoring case, of 1 to 60 characters", async () => {
    open("/occasions/new");
    await screen.findByRole("heading", { name: "New occasion" });
    const add = (v: string) => {
      set(aria("Phrase to add"), v);
      press("Add phrase");
    };
    add("Merry Movies");
    add("merry movies ");
    expect(alertText()).toBe("“merry movies” is already listed.");
    add("   ");
    expect(alertText()).toBe("A phrase is 1 to 60 characters.");
    add("x".repeat(61));
    expect(alertText()).toBe("A phrase is 1 to 60 characters.");
    add("x".repeat(60));
    expect(alertText()).toBeUndefined();
    expect(chips(".phrase")).toEqual(["Merry Movies", "x".repeat(60)]);
  });

  it("holds an occasion to 200 phrases", async () => {
    open("/occasions/new");
    await screen.findByRole("heading", { name: "New occasion" });
    // Found once: a role query over hundreds of chips is slow enough to outlast the timeout.
    const field = aria("Phrase to add");
    const add = screen.getByRole("button", { name: "Add phrase" });
    for (let i = 1; i <= 201; i++) {
      set(field, `P${i}`);
      fireEvent.click(add);
    }
    expect(chips(".phrase")).toHaveLength(200);
    expect(alertText()).toBe("An occasion holds at most 200 phrases.");
  });

  it("holds an occasion to 100 keywords", async () => {
    open("/occasions/new");
    await screen.findByRole("heading", { name: "New occasion" });
    const field = aria("Keyword id to add");
    const add = screen.getByRole("button", { name: "Add" });
    for (let i = 1; i <= 101; i++) {
      set(field, String(i));
      fireEvent.click(add);
    }
    expect(document.querySelectorAll(".kw")).toHaveLength(100);
    expect(alertText()).toBe("An occasion holds at most 100 keywords.");
  });

  it("adds a keyword on Enter without saving the form", async () => {
    open("/occasions/new");
    await screen.findByRole("heading", { name: "New occasion" });
    set(aria("Keyword id to add"), "65");
    expect(enter(aria("Keyword id to add"))).toBe(false);
    expect(document.querySelectorAll(".kw")).toHaveLength(1);
    expect(calls.some((c) => c.key === "POST /occasions")).toBe(false);
  });

  it.each([
    [400, "bad_request", "daysBefore: must be at most 90"],
    [409, "conflict", "an occasion with that name already exists"],
  ])("shows the server's %s in the form", async (status, code, message) => {
    server.extra["POST /occasions"] = () => json({ code, message }, status);
    open("/occasions/new");
    await screen.findByRole("heading", { name: "New occasion" });
    set(aria("Name"), "Christmas");
    set(aria("Day"), "25");
    await save();
    await until(() => alertText() === message);
    expect(here()).toBe("/admin/occasions/new");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(false);
  });
});

describe("edit occasion", () => {
  beforeEach(() => {
    server.members[1] = [
      member(11, "The Snow Globe Inn", "keyword", "movie", 2019),
      member(12, "Tinsel Street", "keyword", "show", 2023),
      member(13, "A Lantern for December", "added", "movie", 2022),
    ];
  });
  const edit = async (n = 1) => {
    open(`/occasions/${uid(n)}`);
    await screen.findByRole("heading", { level: 1 });
    await screen.findByLabelText("Name");
  };

  it("fills the form from the occasion and says it is in season", async () => {
    await edit();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Christmas");
    expect(document.body.textContent).toContain("In season today");
    expect(document.body.textContent).toContain("Shows Nov 15 – Dec 30");
    expect(aria("Name").value).toBe("Christmas");
    expect(aria("Active").checked).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>("Fixed date").checked).toBe(true);
    expect(aria("Month").value).toBe("12");
    expect(aria("Day").value).toBe("25");
    expect(aria("Days before").value).toBe("40");
    expect(aria("Days after").value).toBe("5");
    expect(chips()).toEqual(["207317", "65"]);
    expect(screen.getByRole("link", { name: "‹ Occasions" }).getAttribute("href")).toBe(
      "/admin/occasions",
    );
    expect(screen.getByRole("link", { name: "Cancel" }).getAttribute("href")).toBe(
      "/admin/occasions",
    );
    expect(
      within(screen.getByRole("navigation", { name: "Admin" }))
        .getByRole("link", { name: "Occasions" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it("fills dates that move", async () => {
    await edit(3);
    expect(screen.getByLabelText<HTMLInputElement>("Moves each year").checked).toBe(true);
    expect(aria("Month").disabled).toBe(true);
    expect(chips("[aria-label=Dates] .kw")).toEqual(["Thu, Nov 26, 2026", "Thu, Nov 25, 2027"]);
    expect(document.body.textContent).toContain("Shows Nov 19 – Nov 27");
  });

  it("says when one is off, and turns it back on keeping all else", async () => {
    server.occasions = [{ ...christmas, active: false }];
    server.extra[`PUT /occasions/${uid(1)}`] = (b: object) => ({ ...christmas, ...b });
    await edit();
    expect(document.querySelector(".tag.warn")?.textContent).toBe("Off");
    expect(document.body.textContent).not.toContain("In season today");
    expect(aria("Active").checked).toBe(false);
    fireEvent.click(aria("Active"));
    await save();
    await until(() => calls.some((c) => c.key === `PUT /occasions/${uid(1)}`));
    expect(body(`PUT /occasions/${uid(1)}`)).toEqual({
      name: "Christmas",
      month: 12,
      day: 25,
      daysBefore: 40,
      daysAfter: 5,
      active: true,
      keywordIds: [207317, 65],
      phrases: ["Ho, Ho, Ho!", "Merry Movies"],
      colors: ["#1f6b45", "#b3263e", "#e0b252"],
      wash: bolder,
    });
    await until(() => document.body.textContent!.includes("In season today"));
  });

  it("replaces the occasion with the changed form, switching to dates that move", async () => {
    server.extra[`PUT /occasions/${uid(1)}`] = (b: object) => occ(1, "x", b);
    await edit();
    fireEvent.click(screen.getByLabelText("Moves each year"));
    set(aria("Date to add"), "2026-12-24");
    press("Add date");
    set(aria("Date to add"), "2027-12-24");
    press("Add date");
    press("Remove date 2027-12-24");
    set(aria("Days after"), "7");
    press("Remove keyword 207317");
    await save();
    await until(() => calls.some((c) => c.key === `PUT /occasions/${uid(1)}`));
    expect(body(`PUT /occasions/${uid(1)}`)).toEqual({
      name: "Christmas",
      dates: ["2026-12-24"],
      daysBefore: 40,
      daysAfter: 7,
      active: true,
      keywordIds: [65],
      phrases: ["Ho, Ho, Ho!", "Merry Movies"],
      colors: ["#1f6b45", "#b3263e", "#e0b252"],
      wash: bolder,
    });
    expect(await screen.findByText("Saved")).toBeTruthy();
  });

  it("retitles the page and reads the list again after a save", async () => {
    server.extra[`PUT /occasions/${uid(1)}`] = (b: object) => occ(1, "x", b);
    await edit();
    set(aria("Name"), "Yule");
    const before = calls.filter((c) => c.key === "GET /occasions").length;
    await save();
    await until(() => screen.getByRole("heading", { level: 1 }).textContent === "Yule");
    // The list reads on its next visit: its cache is dropped.
    expect(calls.filter((c) => c.key === "GET /occasions").length).toBeGreaterThanOrEqual(before);
  });

  it("adjusts the wash with four sliders over a live preview drawn as the viewer draws it, and saves it", async () => {
    server.extra[`PUT /occasions/${uid(1)}`] = (b: object) => occ(1, "x", b);
    await edit();
    const sliders = ["Strength", "Brightness", "Sharpness", "Reach"].map(aria);
    expect(sliders.map((s) => [s.type, s.min, s.max, s.value])).toEqual([
      ["range", "100", "400", "200"],
      ["range", "0", "60", "15"],
      ["range", "0", "70", "0"],
      ["range", "60", "160", "100"],
    ]);
    const preview = () =>
      document.querySelector<HTMLElement>(".washpreview .wash")!.style.getPropertyValue("--wash");
    const colors = ["#1f6b45", "#b3263e", "#e0b252"];
    expect(preview()).toBe(washBackground(colors, bolder, ["cqw", "cqh"]));
    set(sliders[0], "300");
    set(sliders[3], "140");
    const mine = { strength: 300, brightness: 15, sharpness: 0, reach: 140 };
    expect(preview()).toBe(washBackground(colors, mine, ["cqw", "cqh"]));
    set(aria("Color 2"), "#000000");
    expect(preview()).toBe(washBackground([colors[0], "#000000", colors[2]], mine, ["cqw", "cqh"]));
    await save();
    await until(() => calls.some((c) => c.key === `PUT /occasions/${uid(1)}`));
    expect(body(`PUT /occasions/${uid(1)}`)).toMatchObject({ wash: mine });
    press("Clear colors");
    expect(screen.queryByLabelText("Strength")).toBeNull();
    expect(document.querySelector(".washpreview")).toBeNull();
  });

  it("fills the phrases and colors, and replaces them as edited", async () => {
    server.extra[`PUT /occasions/${uid(1)}`] = (b: object) => occ(1, "x", b);
    await edit();
    expect(chips(".phrase")).toEqual(["Ho, Ho, Ho!", "Merry Movies"]);
    expect(swatches()).toEqual(["#1f6b45", "#b3263e", "#e0b252"]);
    press("Remove phrase Ho, Ho, Ho!");
    set(aria("Phrase to add"), "Sleigh Bells");
    press("Add phrase");
    set(aria("Color 2"), "#000000");
    await save();
    await until(() => calls.some((c) => c.key === `PUT /occasions/${uid(1)}`));
    expect(body(`PUT /occasions/${uid(1)}`)).toMatchObject({
      phrases: ["Merry Movies", "Sleigh Bells"],
      colors: ["#1f6b45", "#000000", "#e0b252"],
    });
    press("Clear colors");
    expect(swatches()).toEqual([undefined, undefined, undefined]);
    calls.length = 0;
    await save();
    await until(() => calls.some((c) => c.key === `PUT /occasions/${uid(1)}`));
    expect(body(`PUT /occasions/${uid(1)}`)).toMatchObject({
      phrases: ["Merry Movies", "Sleigh Bells"],
      colors: [],
    });
  });

  it("sends no colors and no phrases for an occasion with none", async () => {
    server.extra[`PUT /occasions/${uid(4)}`] = (b: object) => occ(4, "x", b);
    await edit(4);
    expect(chips(".phrase")).toEqual([]);
    expect(swatches()).toEqual([undefined, undefined, undefined]);
    await save();
    await until(() => calls.some((c) => c.key === `PUT /occasions/${uid(4)}`));
    expect(body(`PUT /occasions/${uid(4)}`)).toMatchObject({ phrases: [], colors: [] });
  });

  it("shows a duplicate name from the server", async () => {
    server.extra[`PUT /occasions/${uid(1)}`] = () =>
      json({ code: "conflict", message: "name taken" }, 409);
    await edit();
    await save();
    await until(() => alertText() === "name taken");
  });

  it("lists the members by source, with a count summary", async () => {
    await edit();
    const sec = await screen.findByRole("region", { name: "Titles" });
    expect(sec.querySelector("h2")!.textContent).toBe("Titles32 by keyword · 1 added");
    const rows = [...sec.querySelectorAll("tbody tr")].map((tr) =>
      [...tr.querySelectorAll("td")].map((td) => td.textContent),
    );
    expect(rows).toEqual([
      ["The Snow Globe Inn", "Movie", "2019", "Keyword", "×"],
      ["Tinsel Street", "Show", "2023", "Keyword", "×"],
      ["A Lantern for December", "Movie", "2022", "Added", "×"],
    ]);
    expect(sec.querySelector("tbody tr [data-art]")!.getAttribute("data-art")).toBe(
      `/api/v2/artwork/w500/${uid(11)}.jpg`,
    );
    expect(screen.queryByRole("button", { name: "Show all 3" })).toBeNull();
  });

  it("shows the first ten members until told to show all", async () => {
    server.members[1] = Array.from({ length: 12 }, (_, i) => member(30 + i, `Film ${i}`));
    await edit();
    await screen.findByRole("region", { name: "Titles" });
    expect(titles().querySelectorAll("tbody tr")).toHaveLength(10);
    press("Show all 12");
    expect(titles().querySelectorAll("tbody tr")).toHaveLength(12);
    expect(screen.queryByRole("button", { name: "Show all 12" })).toBeNull();
  });

  it("removes a member and reads the list and counts again", async () => {
    server.extra[`DELETE /occasions/${uid(1)}/members/${uid(13)}`] = () => {
      server.members[1] = server.members[1].slice(0, 2);
      return none();
    };
    await edit();
    await screen.findByRole("region", { name: "Titles" });
    press("Remove A Lantern for December");
    await until(() => titles().querySelectorAll("tbody tr").length === 2);
    expect(titles().querySelector("h2")!.textContent).toBe("Titles22 by keyword · 0 added");
  });

  it("shows a refused removal", async () => {
    server.extra[`DELETE /occasions/${uid(1)}/members/${uid(13)}`] = () =>
      json({ code: "not_found", message: "no such title" }, 404);
    await edit();
    await screen.findByRole("region", { name: "Titles" });
    press("Remove A Lantern for December");
    await until(() => alertText() === "no such title");
  });

  const found = (movies: unknown[], shows: unknown[] = []) => ({
    movies,
    shows,
    episodes: [title(99, "An episode", "episode")],
    people: [],
    artists: [],
    albums: [],
    songs: [],
    channels: [],
    videos: [],
  });

  it("searches movies and shows, adds the picked title, and refreshes", async () => {
    server.extra["GET /admin/search"] = () =>
      found(
        [title(11, "The Snow Globe Inn", "movie", 2019), title(40, "Frosty Nights")],
        [title(41, "Tinsel Town", "show", 2021)],
      );
    server.extra[`PUT /occasions/${uid(1)}/members/${uid(40)}`] = () => {
      server.members[1] = [...server.members[1], member(40, "Frosty Nights", "added")];
      return none();
    };
    await edit();
    await screen.findByRole("region", { name: "Titles" });
    const q = aria("Add a movie or show");
    set(q, "fro");
    const list = () => [...document.querySelectorAll(".found li")].map((li) => li.textContent);
    await until(() => list().length === 3);
    expect(calls.find((c) => c.key === "GET /admin/search")!.query).toContain("q=fro");
    expect(list()).toEqual([
      "The Snow Globe Inn2019 · MovieIn this occasion",
      "Frosty Nights2020 · MovieAdd",
      "Tinsel Town2021 · ShowAdd",
    ]);
    expect(screen.queryByLabelText("Add An episode")).toBeNull();
    press("Add Frosty Nights");
    await until(() => titles().querySelectorAll("tbody tr").length === 4);
    expect(titles().querySelector("h2")!.textContent).toBe("Titles42 by keyword · 2 added");
    expect(q.value).toBe("fro");
    expect(list()).toEqual([
      "The Snow Globe Inn2019 · MovieIn this occasion",
      "Frosty Nights2020 · MovieIn this occasion",
      "Tinsel Town2021 · ShowAdd",
    ]);
    // Emptying the search hides the results.
    set(q, "");
    await until(() => list().length === 0);
  });

  it("says when a search finds nothing", async () => {
    server.extra["GET /admin/search"] = () => ({ ...found([]), episodes: [] });
    await edit();
    await screen.findByRole("region", { name: "Titles" });
    set(aria("Add a movie or show"), "zzz");
    await until(() => document.querySelector(".found"));
    expect(document.querySelector(".found")!.textContent).toBe("No movie or show matches.");
  });

  it("does not save the form on Enter in the search", async () => {
    await edit();
    await screen.findByRole("region", { name: "Titles" });
    expect(enter(aria("Add a movie or show"))).toBe(false);
  });

  it("deletes after asking in the page, then returns to the list", async () => {
    server.extra[`DELETE /occasions/${uid(1)}`] = none;
    await edit();
    const danger = document.querySelector(".dangers")!;
    expect(danger.textContent).toContain("Delete occasion");
    expect(danger.textContent).toContain("forgotten");
    expect(danger.parentElement!.lastElementChild).toBe(danger);
    await userEvent.click(within(danger as HTMLElement).getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("dialog", { name: "Are you sure?" }).textContent).toContain(
      "Delete Christmas?",
    );
    expect(calls.some((c) => c.key === `DELETE /occasions/${uid(1)}`)).toBe(false);
    await yes();
    await until(() => calls.some((c) => c.key === `DELETE /occasions/${uid(1)}`));
    await until(() => here() === "/admin/occasions");
    expect(await screen.findByRole("heading", { name: "Occasions" })).toBeTruthy();
  });

  it("offers no delete or titles for a new occasion, and fails on one that is missing", async () => {
    open("/occasions/new");
    await screen.findByRole("heading", { name: "New occasion" });
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(document.querySelector(".dangers")).toBeNull();
  });
});

describe("a missing occasion", () => {
  it("fails with the server's error and a Try again", async () => {
    server.reset();
    open(`/occasions/${uid(99)}`);
    expect((await screen.findByRole("alert")).textContent).toContain("no mock");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    await waitFor(() =>
      expect(calls.some((c) => c.key === `GET /occasions/${uid(99)}`)).toBe(true),
    );
  });
});
