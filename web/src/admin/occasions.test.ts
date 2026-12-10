// Component tests: the Occasions pages against a mocked API, on a fixed local day.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boot } from "../app";
import { setToken } from "../shared/api";
import { uid } from "../api/uid";
import { washBackground } from "../viewer/wash";
import { calls, mockFetch, type Handler } from "../shared/testSupport";

const adult = {
  id: uid(1),
  kind: "adult",
  name: "Ada",
  email: "ada@example.com",
  isAdmin: true,
  householdId: uid(1),
  hasPin: false,
  pinLocked: false,
  pending: false,
  filterMode: "ratings",
  createdAt: "2026-01-01T00:00:00Z",
  modifiedAt: "2026-01-01T00:00:00Z",
};
const device = {
  id: uid(9),
  name: "Admin web",
  platform: "web",
  accountId: uid(1),
  householdId: uid(1),
  createdAt: "2026-01-01T00:00:00Z",
};
const page = (items: unknown[]) => ({ items });
const err = (status: number, code: string, message: string) =>
  new Response(JSON.stringify({ code, message }), {
    status,
    headers: { "content-type": "application/json" },
  });
const settle = async () => {
  for (let i = 0; i < 16; i++) await new Promise((r) => setTimeout(r, 0));
};
const click = (el: Element | null | undefined) => (el as HTMLElement).click();
/** The open "Are you sure?" dialog: its text, and its Yes or No. */
const asked = () => [...document.querySelectorAll(".dialog")].at(-1)?.textContent;
const answer = (t: "Yes" | "No") =>
  (
    [...document.querySelectorAll(".dialog button")].filter((b) => b.textContent === t).at(-1) as
      HTMLElement | undefined
  )?.click();
const byText = (sel: string, text: string) =>
  [...document.querySelectorAll(sel)].find((e) => e.textContent?.trim() === text) as
    HTMLElement | undefined;
const control = (label: string) =>
  [...document.querySelectorAll("label")].find((l) => l.textContent === label)
    ?.control as HTMLInputElement;
const aria = <T extends HTMLElement>(label: string) =>
  document.querySelector<T>(`[aria-label="${label}"]`)!;
const set = (el: HTMLInputElement | HTMLSelectElement, value: string) => {
  el.value = value;
  el.dispatchEvent(
    new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
  );
};
const submit = () =>
  document.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
const alertText = () => document.querySelector("[role=alert]:not([hidden])")?.textContent;
const body = (key: string) => calls.find((c) => c.key === key)!.body;

const bolder = { strength: 200, brightness: 15, sharpness: 0, reach: 100 };
const occ = (id: number, name: string, extra: object) => ({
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
const christmas = occ(1, "Christmas", {
  month: 12,
  day: 25,
  daysBefore: 40,
  daysAfter: 5,
  keywordIds: [207317, 65],
  phrases: ["Ho, Ho, Ho!", "Merry Movies"],
  colors: ["#1f6b45", "#b3263e", "#e0b252"],
});
const phrases = () =>
  [...document.querySelectorAll(".phrase")].map((k) => k.firstChild?.textContent);
const swatches = () =>
  [1, 2, 3].map(
    (n) => document.querySelector<HTMLInputElement>(`[aria-label="Color ${n}"]`)?.value,
  );
const six = [
  occ(6, "Halloween", { month: 10, day: 31, daysBefore: 30, daysAfter: 1 }),
  occ(5, "Valentine's Day", { month: 2, day: 14, daysBefore: 10 }),
  occ(4, "Snow days", { month: 1, day: 15, daysBefore: 14, daysAfter: 30 }),
  occ(3, "Thanksgiving", {
    dates: ["2026-11-26", "2027-11-25"],
    daysBefore: 7,
    daysAfter: 1,
  }),
  occ(2, "New Year's Eve", { month: 12, day: 31, daysBefore: 40, daysAfter: 1 }),
  christmas,
];
const title = (id: number, name: string, kind = "movie", year = 2020) => ({
  id: uid(id),
  posterUrl: `/api/v2/artwork/w500/${uid(id)}.jpg`,
  libraryId: uid(1),
  kind,
  parsedTitle: name.toLowerCase(),
  metadata: { provider: "tmdb", status: "matched", title: name, releaseDate: `${year}-01-01` },
  addedAt: "",
  modifiedAt: "",
});
const member = (id: number, name: string, via = "keyword", kind = "movie", year = 2020) => ({
  item: title(id, name, kind, year),
  via,
});

let occasions: unknown[];
let members: Record<number, unknown[]>;
let extra: Record<string, Handler | unknown>;
const routes = () => {
  setToken("t");
  return mockFetch({
    "GET /health": { status: "ok", version: "1.2.3", setupRequired: false, serverName: "Den" },
    "GET /me": {
      device,
      account: adult,
      activeProfileId: uid(1),
      household: { id: uid(1), name: "Ada", adultId: uid(1), createdAt: "" },
      profiles: [adult],
    },
    "GET /occasions": () => page(occasions),
    ...Object.fromEntries(
      [1, 2, 3, 4, 5, 6, 7].flatMap((n) => [
        [
          `GET /occasions/${uid(n)}`,
          () => (occasions as { id: string }[]).find((o) => o.id === uid(n)),
        ],
        [`GET /occasions/${uid(n)}/members`, () => page(members[n] ?? [])],
      ]),
    ),
    ...extra,
  });
};

let root: HTMLElement;
beforeEach(() => {
  // Only the clock: the tests wait on real timers.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 22, 9, 30));
  calls.length = 0;
  document.body.replaceChildren((root = document.createElement("div")));
  localStorage.clear();
  location.hash = "#/admin";
  occasions = six;
  members = { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
  extra = {};
});
afterEach(() => vi.useRealTimers());

const open = async (hash: string) => {
  location.hash = hash;
  await boot(root, { fetch: routes() });
  await settle();
};

describe("occasions list", () => {
  it("sits after Stations in the nav", async () => {
    await open("#/admin/occasions");
    const nav = [...root.querySelectorAll("nav a")].map((a) => a.textContent);
    expect(nav.indexOf("Occasions")).toBe(nav.indexOf("Stations") + 1);
    expect(document.title).toBe("Occasions - Den Admin");
  });

  it("lists those in season first, then by next start, each with its window and count", async () => {
    members[1] = Array.from({ length: 3 }, (_, i) => member(10 + i, `Film ${i}`));
    members[6] = [member(20, "Carved")];
    await open("#/admin/occasions");
    expect(root.textContent).toContain("6 occasions · 3 in season today, Sun, Nov 22");
    const rows = [...root.querySelectorAll("tbody tr")].map((tr) =>
      [...tr.querySelectorAll("td")].map((td) => td.textContent),
    );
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
      [...root.querySelectorAll("tbody tr")[row].querySelectorAll<HTMLElement>(".swatches i")].map(
        (i) => i.style.background,
      );
    expect(swatches(0)).toEqual(["rgb(31, 107, 69)", "rgb(179, 38, 62)", "rgb(224, 178, 82)"]);
    expect(swatches(1)).toEqual([]);
    const edit = root.querySelector<HTMLAnchorElement>("a[aria-label='Edit Christmas']")!;
    expect(edit.getAttribute("href")).toBe(`#/admin/occasions/${uid(1)}`);
    expect(byText("a", "Add occasion")!.getAttribute("href")).toBe("#/admin/occasions/new");
  });

  it("sorts by a clicked header: When by next date, Titles by number, Active by state", async () => {
    members[1] = Array.from({ length: 3 }, (_, i) => member(10 + i, `Film ${i}`));
    members[6] = [member(20, "Carved")];
    occasions = [...six.slice(0, 5), { ...christmas, active: false }];
    await open("#/admin/occasions");
    const names = () =>
      [...root.querySelectorAll("tbody tr")].map((tr) => tr.querySelector("b")!.textContent);
    const sortBy = (n: string) => click(byText("th button", n));
    sortBy("Name");
    expect(names()).toEqual([
      "Christmas",
      "Halloween",
      "New Year's Eve",
      "Snow days",
      "Thanksgiving",
      "Valentine's Day",
    ]);
    sortBy("Titles");
    expect(names()[5]).toBe("Christmas");
    expect(names()[4]).toBe("Halloween");
    sortBy("When");
    expect(names()).toEqual([
      "Thanksgiving",
      "Christmas",
      "New Year's Eve",
      "Snow days",
      "Valentine's Day",
      "Halloween",
    ]);
    sortBy("Active");
    expect(names()[0]).toBe("Christmas");
    sortBy("Today");
    expect(names()[5]).toBe("Christmas");
  });

  it("counts every page of members", async () => {
    extra[`GET /occasions/${uid(1)}/members`] = (_: unknown, url: URL) =>
      url.searchParams.get("offset") === "0"
        ? { items: [member(1, "A"), member(2, "B")], nextOffset: 2 }
        : { items: [member(3, "C")] };
    await open("#/admin/occasions");
    expect(root.querySelector("tbody tr")!.querySelectorAll("td")[2].textContent).toBe("3");
  });

  it("names the next date of an occasion with none this year", async () => {
    occasions = [occ(7, "Spring", { dates: ["2027-03-28"], daysBefore: 7 })];
    await open("#/admin/occasions");
    const cells = [...root.querySelectorAll("tbody td")].map((td) => td.textContent);
    expect(cells[1]).toBe("Sun, Mar 28 (7 days before + 0 days after)Mar 21 – Mar 28");
    expect(cells[3]).toBe("Starts Mar 21");
  });

  it("says so when an occasion has no date to come", async () => {
    occasions = [occ(7, "Lost", { dates: ["2025-04-20"] })];
    await open("#/admin/occasions");
    const cells = [...root.querySelectorAll("tbody td")].map((td) => td.textContent);
    expect(cells[1]).toBe("No date for 2026");
    expect(cells[3]).toBe("No date for 2026");
  });

  it("lists every occasion, an inactive one dimmed and labeled Off", async () => {
    occasions = [...six.slice(0, 5), { ...christmas, active: false }];
    await open("#/admin/occasions");
    const tr = aria<HTMLInputElement>("Christmas active").closest("tr")!;
    expect(tr.classList.contains("off")).toBe(true);
    expect(tr.querySelectorAll("td")[3].textContent).toBe("Off");
    expect(aria<HTMLInputElement>("Christmas active").checked).toBe(false);
    expect(
      aria<HTMLInputElement>("Halloween active").closest("tr")!.classList.contains("off"),
    ).toBe(false);
    expect(root.textContent).toContain("6 occasions · 2 in season today");
    expect(root.querySelectorAll("tbody tr")).toHaveLength(6);
  });

  it("turns an occasion off and on with its switch, keeping all else", async () => {
    extra[`PUT /occasions/${uid(1)}`] = (b: object) => ({ ...christmas, ...b });
    await open("#/admin/occasions");
    const sw = aria<HTMLInputElement>("Christmas active");
    expect(sw.type).toBe("checkbox");
    expect(sw.getAttribute("role")).toBe("switch");
    expect(sw.checked).toBe(true);
    click(sw);
    await settle();
    expect(body(`PUT /occasions/${uid(1)}`)).toEqual({
      name: "Christmas",
      month: 12,
      day: 25,
      daysBefore: 40,
      daysAfter: 5,
      keywordIds: [207317, 65],
      active: false,
    });
    const tr = sw.closest("tr")!;
    expect(tr.classList.contains("off")).toBe(true);
    expect(tr.querySelectorAll("td")[3].textContent).toBe("Off");
    expect(root.textContent).toContain("6 occasions · 2 in season today");
    calls.length = 0;
    click(sw);
    await settle();
    expect(body(`PUT /occasions/${uid(1)}`)).toMatchObject({ active: true });
    expect(tr.classList.contains("off")).toBe(false);
    expect(tr.querySelectorAll("td")[3].textContent).toBe("In season");
  });

  it("flips a refused switch back and says why", async () => {
    extra[`PUT /occasions/${uid(1)}`] = () => err(400, "bad_request", "nope");
    await open("#/admin/occasions");
    const sw = aria<HTMLInputElement>("Christmas active");
    click(sw);
    await settle();
    expect(sw.checked).toBe(true);
    expect(alertText()).toBe("nope");
    expect(sw.closest("tr")!.classList.contains("off")).toBe(false);
  });

  it("shows an empty state", async () => {
    occasions = [];
    await open("#/admin/occasions");
    expect(root.textContent).toContain("No occasions yet.");
    expect(root.querySelector("table")).toBeNull();
  });
});

describe("new occasion", () => {
  beforeEach(() => {
    extra["POST /occasions"] = (b: object) => {
      const made = occ(7, "x", b);
      occasions = [...occasions, made];
      return made;
    };
  });

  it("saves dates of its own and moves to the occasion's page", async () => {
    await open("#/admin/occasions/new");
    expect(root.querySelector("h1")!.textContent).toBe("New occasion");
    expect(document.querySelector("section[aria-label=Titles]")).toBeNull();
    expect(root.textContent).not.toMatch(/holiday/i);
    expect(aria<HTMLInputElement>("Active").checked).toBe(true);
    expect(control("Fixed date").checked).toBe(true);
    click(control("Moves each year"));
    expect(aria<HTMLSelectElement>("Month").disabled).toBe(true);
    set(control("Name"), "  Yule ");
    set(aria<HTMLInputElement>("Date to add"), "2027-12-21");
    click(byText("button", "Add date"));
    set(aria<HTMLInputElement>("Date to add"), "2026-12-21");
    const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    aria<HTMLInputElement>("Date to add").dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    set(aria<HTMLInputElement>("Date to add"), "2026-12-22");
    click(byText("button", "Add date"));
    expect(alertText()).toBe("2026 already has a date.");
    expect(
      [...document.querySelectorAll("[aria-label=Dates] .kw")].map(
        (k) => k.firstChild?.textContent,
      ),
    ).toEqual(["Mon, Dec 21, 2026", "Tue, Dec 21, 2027"]);
    set(control("Days before"), "40");
    set(control("Days after"), "5");
    expect(root.textContent).toContain("Shows from Wed, Nov 11 through Sat, Dec 26.");
    submit();
    await settle();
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
    expect(location.hash).toBe(`#/admin/occasions/${uid(7)}`);
  });

  it("asks for a date before saving one that moves", async () => {
    await open("#/admin/occasions/new");
    set(control("Name"), "Yule");
    click(control("Moves each year"));
    submit();
    await settle();
    expect(alertText()).toBe("Add at least one date.");
    expect(calls.some((c) => c.key === "POST /occasions")).toBe(false);
  });

  it("saves one turned off", async () => {
    await open("#/admin/occasions/new");
    set(control("Name"), "Later");
    set(aria<HTMLSelectElement>("Month"), "3");
    set(aria<HTMLInputElement>("Day"), "1");
    click(aria("Active"));
    submit();
    await settle();
    expect(body("POST /occasions")).toMatchObject({ month: 3, day: 1, active: false });
  });

  it("saves a fixed month and day, with keyword ids", async () => {
    await open("#/admin/occasions/new");
    expect(aria<HTMLInputElement>("Date to add").disabled).toBe(true);
    expect(aria<HTMLSelectElement>("Month").disabled).toBe(false);
    set(control("Name"), "Spooky");
    set(aria<HTMLSelectElement>("Month"), "10");
    set(aria<HTMLInputElement>("Day"), "31");
    set(aria<HTMLInputElement>("Keyword id to add"), "3335");
    click(byText("button", "Add"));
    submit();
    await settle();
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
    await open("#/admin/occasions/new");
    set(aria<HTMLSelectElement>("Month"), "12");
    set(aria<HTMLInputElement>("Day"), "25");
    set(control("Days before"), "40");
    set(control("Days after"), "5");
    expect(root.textContent).toContain("Shows from Sun, Nov 15 through Wed, Dec 30.");
    set(aria<HTMLSelectElement>("Month"), "1");
    set(aria<HTMLInputElement>("Day"), "5");
    expect(root.textContent).toContain("Shows from Thu, Nov 26 through Sun, Jan 10.");
    set(aria<HTMLSelectElement>("Month"), "2");
    set(aria<HTMLInputElement>("Day"), "29");
    expect(root.textContent).toContain("Shows from Thu, Jan 20, 2028 through Sun, Mar 5, 2028.");
  });

  it("names a year without a date", async () => {
    await open("#/admin/occasions/new");
    click(control("Moves each year"));
    set(aria<HTMLInputElement>("Date to add"), "2025-04-20");
    click(byText("button", "Add date"));
    expect(root.textContent).toContain("No date for 2026.");
  });

  it.each([
    ["an empty name", () => set(control("Name"), "  "), "Name must be 1 to 100 characters."],
    [
      "a name over 100 characters",
      () => set(control("Name"), "x".repeat(101)),
      "Name must be 1 to 100 characters.",
    ],
    [
      "a window of 91 days before",
      () => set(control("Days before"), "91"),
      "Days before must be a whole number from 0 to 90.",
    ],
    [
      "a fractional window after",
      () => set(control("Days after"), "1.5"),
      "Days after must be a whole number from 0 to 90.",
    ],
    [
      "a blank window after",
      () => set(control("Days after"), ""),
      "Days after must be a whole number from 0 to 90.",
    ],
    [
      "a day the month lacks",
      () => {
        click(control("Fixed date"));
        set(aria<HTMLSelectElement>("Month"), "4");
        set(aria<HTMLInputElement>("Day"), "31");
      },
      "Day must be a day of that month.",
    ],
  ])("refuses %s without asking the server", async (_, change, message) => {
    await open("#/admin/occasions/new");
    set(control("Name"), "Valid");
    change();
    submit();
    await settle();
    expect(alertText()).toBe(message);
    expect(calls.some((c) => c.key === "POST /occasions")).toBe(false);
  });

  it("takes a keyword id once, as a whole number above zero", async () => {
    await open("#/admin/occasions/new");
    const add = (v: string) => {
      set(aria<HTMLInputElement>("Keyword id to add"), v);
      click(byText("button", "Add"));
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
    expect([...document.querySelectorAll(".kw")].map((k) => k.firstChild?.textContent)).toEqual([
      "65",
      "207317",
    ]);
    click(aria("Remove keyword 65"));
    expect([...document.querySelectorAll(".kw")].map((k) => k.firstChild?.textContent)).toEqual([
      "207317",
    ]);
  });

  it("sends the phrases and colors given, and no wash before the server's", async () => {
    await open("#/admin/occasions/new");
    set(control("Name"), "Yule");
    set(aria<HTMLInputElement>("Day"), "21");
    set(aria<HTMLInputElement>("Phrase to add"), "  Yuletide  ");
    const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    aria<HTMLInputElement>("Phrase to add").dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    click(byText("button", "Add colors"));
    expect(swatches().every((c) => /^#[0-9a-f]{6}$/i.test(c!))).toBe(true);
    // The server's defaults are known once it is saved.
    expect(control("Strength")).toBeUndefined();
    submit();
    await settle();
    expect(body("POST /occasions")).toMatchObject({ phrases: ["Yuletide"], colors: swatches() });
    expect(body("POST /occasions")).not.toHaveProperty("wash");
  });

  it("starts Add colors from neutral ones", async () => {
    await open("#/admin/occasions/new");
    click(byText("button", "Add colors"));
    expect(swatches()).toEqual(["#2e6b8a", "#6b3a2e", "#5b6b3f"]);
  });

  it("takes a phrase once ignoring case, of 1 to 60 characters", async () => {
    await open("#/admin/occasions/new");
    const add = (v: string) => {
      set(aria<HTMLInputElement>("Phrase to add"), v);
      click(byText("button", "Add phrase"));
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
    expect(phrases()).toEqual(["Merry Movies", "x".repeat(60)]);
  });

  it("holds an occasion to 200 phrases", async () => {
    await open("#/admin/occasions/new");
    for (let i = 1; i <= 201; i++) {
      set(aria<HTMLInputElement>("Phrase to add"), `P${i}`);
      click(byText("button", "Add phrase"));
    }
    expect(phrases()).toHaveLength(200);
    expect(alertText()).toBe("An occasion holds at most 200 phrases.");
  });

  it("holds an occasion to 100 keywords", async () => {
    await open("#/admin/occasions/new");
    for (let i = 1; i <= 101; i++) {
      set(aria<HTMLInputElement>("Keyword id to add"), String(i));
      click(byText("button", "Add"));
    }
    expect(document.querySelectorAll(".kw")).toHaveLength(100);
    expect(alertText()).toBe("An occasion holds at most 100 keywords.");
  });

  it("adds a keyword on Enter without saving the form", async () => {
    await open("#/admin/occasions/new");
    const input = aria<HTMLInputElement>("Keyword id to add");
    set(input, "65");
    const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(document.querySelectorAll(".kw")).toHaveLength(1);
  });

  it.each([
    [400, "bad_request", "daysBefore: must be at most 90"],
    [409, "conflict", "an occasion with that name already exists"],
  ])("shows the server's %s in the form", async (status, code, message) => {
    extra["POST /occasions"] = () => err(status, code, message);
    await open("#/admin/occasions/new");
    set(control("Name"), "Christmas");
    set(aria<HTMLInputElement>("Day"), "25");
    submit();
    await settle();
    expect(alertText()).toBe(message);
    expect(location.hash).toBe("#/admin/occasions/new");
  });
});

describe("edit occasion", () => {
  beforeEach(() => {
    members[1] = [
      member(11, "The Snow Globe Inn", "keyword", "movie", 2019),
      member(12, "Tinsel Street", "keyword", "show", 2023),
      member(13, "A Lantern for December", "added", "movie", 2022),
    ];
  });

  it("fills the form from the occasion and says it is in season", async () => {
    await open(`#/admin/occasions/${uid(1)}`);
    expect(root.querySelector("h1")!.textContent).toBe("Christmas");
    expect(root.textContent).toContain("In season today");
    expect(root.textContent).toContain("Shows Nov 15 – Dec 30");
    expect(control("Name").value).toBe("Christmas");
    expect(aria<HTMLInputElement>("Active").checked).toBe(true);
    expect(control("Fixed date").checked).toBe(true);
    expect(aria<HTMLSelectElement>("Month").value).toBe("12");
    expect(aria<HTMLInputElement>("Day").value).toBe("25");
    expect(control("Days before").value).toBe("40");
    expect(control("Days after").value).toBe("5");
    expect([...document.querySelectorAll(".kw")].map((k) => k.firstChild?.textContent)).toEqual([
      "207317",
      "65",
    ]);
    expect(byText("a", "Occasions")!.getAttribute("href")).toBe("#/admin/occasions");
    expect(byText("a", "Cancel")!.getAttribute("href")).toBe("#/admin/occasions");
    expect(document.querySelector("nav a[aria-current=page]")!.textContent).toBe("Occasions");
  });

  it("fills dates that move", async () => {
    await open(`#/admin/occasions/${uid(3)}`);
    expect(control("Moves each year").checked).toBe(true);
    expect(aria<HTMLSelectElement>("Month").disabled).toBe(true);
    expect(
      [...document.querySelectorAll("[aria-label=Dates] .kw")].map(
        (k) => k.firstChild?.textContent,
      ),
    ).toEqual(["Thu, Nov 26, 2026", "Thu, Nov 25, 2027"]);
    expect(root.textContent).toContain("Shows Nov 19 – Nov 27");
  });

  it("says when one is off, and turns it back on keeping all else", async () => {
    occasions = [{ ...christmas, active: false }];
    extra[`PUT /occasions/${uid(1)}`] = (b: object) => ({ ...christmas, ...b });
    await open(`#/admin/occasions/${uid(1)}`);
    expect(byText(".tag", "Off")).toBeTruthy();
    expect(root.textContent).not.toContain("In season today");
    expect(aria<HTMLInputElement>("Active").checked).toBe(false);
    click(aria("Active"));
    submit();
    await settle();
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
    expect(root.textContent).toContain("In season today");
  });

  it("replaces the occasion with the changed form, switching to dates that move", async () => {
    extra[`PUT /occasions/${uid(1)}`] = (b: object) => occ(1, "x", b);
    await open(`#/admin/occasions/${uid(1)}`);
    click(control("Moves each year"));
    set(aria<HTMLInputElement>("Date to add"), "2026-12-24");
    click(byText("button", "Add date"));
    set(aria<HTMLInputElement>("Date to add"), "2027-12-24");
    click(byText("button", "Add date"));
    click(aria("Remove date 2027-12-24"));
    set(control("Days after"), "7");
    click(aria("Remove keyword 207317"));
    submit();
    await settle();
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
    expect(root.textContent).toContain("Saved");
  });

  it("adjusts the wash with four sliders over a live preview drawn as the viewer draws it, and saves it", async () => {
    extra[`PUT /occasions/${uid(1)}`] = (b: object) => occ(1, "x", b);
    await open(`#/admin/occasions/${uid(1)}`);
    const sliders = ["Strength", "Brightness", "Sharpness", "Reach"].map(control);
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
    set(aria<HTMLInputElement>("Color 2"), "#000000");
    expect(preview()).toBe(washBackground([colors[0], "#000000", colors[2]], mine, ["cqw", "cqh"]));
    submit();
    await settle();
    expect(body(`PUT /occasions/${uid(1)}`)).toMatchObject({ wash: mine });
    click(byText("button", "Clear colors"));
    expect(control("Strength")).toBeUndefined();
    expect(document.querySelector(".washpreview")).toBeNull();
  });

  it("fills the phrases and colors, and replaces them as edited", async () => {
    extra[`PUT /occasions/${uid(1)}`] = (b: object) => occ(1, "x", b);
    await open(`#/admin/occasions/${uid(1)}`);
    expect(phrases()).toEqual(["Ho, Ho, Ho!", "Merry Movies"]);
    expect(swatches()).toEqual(["#1f6b45", "#b3263e", "#e0b252"]);
    click(aria("Remove phrase Ho, Ho, Ho!"));
    set(aria<HTMLInputElement>("Phrase to add"), "Sleigh Bells");
    click(byText("button", "Add phrase"));
    set(aria<HTMLInputElement>("Color 2"), "#000000");
    submit();
    await settle();
    expect(body(`PUT /occasions/${uid(1)}`)).toMatchObject({
      phrases: ["Merry Movies", "Sleigh Bells"],
      colors: ["#1f6b45", "#000000", "#e0b252"],
    });
    click(byText("button", "Clear colors"));
    expect(swatches()).toEqual([undefined, undefined, undefined]);
    calls.length = 0;
    submit();
    await settle();
    expect(body(`PUT /occasions/${uid(1)}`)).toMatchObject({
      phrases: ["Merry Movies", "Sleigh Bells"],
      colors: [],
    });
  });

  it("sends no colors and no phrases for an occasion with none", async () => {
    extra[`PUT /occasions/${uid(4)}`] = (b: object) => occ(4, "x", b);
    await open(`#/admin/occasions/${uid(4)}`);
    expect(phrases()).toEqual([]);
    expect(swatches()).toEqual([undefined, undefined, undefined]);
    submit();
    await settle();
    expect(body(`PUT /occasions/${uid(4)}`)).toMatchObject({ phrases: [], colors: [] });
  });

  it("shows a duplicate name from the server", async () => {
    extra[`PUT /occasions/${uid(1)}`] = () => err(409, "conflict", "name taken");
    await open(`#/admin/occasions/${uid(1)}`);
    submit();
    await settle();
    expect(alertText()).toBe("name taken");
  });

  it("lists the members by source, with a count summary", async () => {
    await open(`#/admin/occasions/${uid(1)}`);
    const sec = document.querySelector("section[aria-label=Titles]")!;
    expect(sec.querySelector("h2")!.textContent).toBe("Titles32 by keyword · 1 added");
    const rows = [...sec.querySelectorAll("tbody tr")].map((tr) =>
      [...tr.querySelectorAll("td")].map((td) => td.textContent),
    );
    expect(rows).toEqual([
      ["The Snow Globe Inn", "Movie", "2019", "Keyword", "×"],
      ["Tinsel Street", "Show", "2023", "Keyword", "×"],
      ["A Lantern for December", "Movie", "2022", "Added", "×"],
    ]);
    expect(sec.querySelector("tbody tr i")!.getAttribute("data-art")).toBe(
      `/api/v2/artwork/w500/${uid(11)}.jpg`,
    );
    expect(byText("button", "Show all 3")).toBeUndefined();
  });

  it("shows the first ten members until told to show all", async () => {
    members[1] = Array.from({ length: 12 }, (_, i) => member(30 + i, `Film ${i}`));
    await open(`#/admin/occasions/${uid(1)}`);
    expect(document.querySelectorAll("section[aria-label=Titles] tbody tr")).toHaveLength(10);
    click(byText("button", "Show all 12"));
    expect(document.querySelectorAll("section[aria-label=Titles] tbody tr")).toHaveLength(12);
    expect(byText("button", "Show all 12")).toBeUndefined();
  });

  it("removes a member and reads the list and counts again", async () => {
    extra[`DELETE /occasions/${uid(1)}/members/${uid(13)}`] = () => {
      members[1] = members[1].slice(0, 2);
      return null;
    };
    await open(`#/admin/occasions/${uid(1)}`);
    click(aria("Remove A Lantern for December"));
    await settle();
    expect(calls.some((c) => c.key === `DELETE /occasions/${uid(1)}/members/${uid(13)}`)).toBe(
      true,
    );
    const sec = document.querySelector("section[aria-label=Titles]")!;
    expect(sec.querySelector("h2")!.textContent).toBe("Titles22 by keyword · 0 added");
    expect(sec.querySelectorAll("tbody tr")).toHaveLength(2);
  });

  it("shows a refused removal", async () => {
    extra[`DELETE /occasions/${uid(1)}/members/${uid(13)}`] = () =>
      err(404, "not_found", "no such title");
    await open(`#/admin/occasions/${uid(1)}`);
    click(aria("Remove A Lantern for December"));
    await settle();
    expect(alertText()).toBe("no such title");
  });

  it("searches movies and shows, adds the picked title, and refreshes", async () => {
    extra["GET /admin/search"] = () => ({
      movies: [title(11, "The Snow Globe Inn", "movie", 2019), title(40, "Frosty Nights")],
      shows: [title(41, "Tinsel Town", "show", 2021)],
      episodes: [title(99, "An episode", "episode")],
      people: [],
      artists: [],
      albums: [],
      songs: [],
      channels: [],
      videos: [],
    });
    extra[`PUT /occasions/${uid(1)}/members/${uid(40)}`] = () => {
      members[1] = [...members[1], member(40, "Frosty Nights", "added")];
      return null;
    };
    await open(`#/admin/occasions/${uid(1)}`);
    const q = aria<HTMLInputElement>("Add a movie or show");
    set(q, "fro");
    await new Promise((r) => setTimeout(r, 300));
    expect(calls.find((c) => c.key === "GET /admin/search")!.query).toContain("q=fro");
    const found = [...document.querySelectorAll(".found li")].map((li) => li.textContent);
    expect(found).toEqual([
      "The Snow Globe Inn2019 · MovieIn this occasion",
      "Frosty Nights2020 · MovieAdd",
      "Tinsel Town2021 · ShowAdd",
    ]);
    expect(document.querySelector("[aria-label='Add An episode']")).toBeNull();
    click(aria("Add Frosty Nights"));
    await settle();
    expect(calls.some((c) => c.key === `PUT /occasions/${uid(1)}/members/${uid(40)}`)).toBe(true);
    const sec = document.querySelector("section[aria-label=Titles]")!;
    expect(sec.querySelector("h2")!.textContent).toBe("Titles42 by keyword · 2 added");
    expect(sec.querySelectorAll("tbody tr")).toHaveLength(4);
    expect(q.value).toBe("fro");
    expect([...document.querySelectorAll(".found li")].map((li) => li.textContent)).toEqual([
      "The Snow Globe Inn2019 · MovieIn this occasion",
      "Frosty Nights2020 · MovieIn this occasion",
      "Tinsel Town2021 · ShowAdd",
    ]);
  });

  it("says when a search finds nothing", async () => {
    extra["GET /admin/search"] = () => ({
      movies: [],
      shows: [],
      episodes: [],
      people: [],
      artists: [],
      albums: [],
      songs: [],
      channels: [],
      videos: [],
    });
    await open(`#/admin/occasions/${uid(1)}`);
    set(aria<HTMLInputElement>("Add a movie or show"), "zzz");
    await new Promise((r) => setTimeout(r, 300));
    expect(document.querySelector(".found")!.textContent).toBe("No movie or show matches.");
  });

  it("deletes after asking in the page, then returns to the list", async () => {
    extra[`DELETE /occasions/${uid(1)}`] = () => null;
    await open(`#/admin/occasions/${uid(1)}`);
    const danger = root.querySelector(".dangers")!;
    expect(danger.textContent).toContain("Delete occasion");
    expect(danger.textContent).toContain("forgotten");
    expect(danger.parentElement!.lastElementChild).toBe(danger);
    click(byText("button", "Delete"));
    expect(asked()).toContain("Delete Christmas?");
    expect(calls.some((c) => c.key === `DELETE /occasions/${uid(1)}`)).toBe(false);
    answer("Yes");
    await settle();
    expect(calls.some((c) => c.key === `DELETE /occasions/${uid(1)}`)).toBe(true);
    expect(location.hash).toBe("#/admin/occasions");
  });

  it("offers no delete or titles for a new occasion, and fails on one that is missing", async () => {
    await open("#/admin/occasions/new");
    expect(byText("button", "Delete")).toBeUndefined();
    expect(root.querySelector(".dangers")).toBeNull();
    await open(`#/admin/occasions/${uid(99)}`);
    expect(root.querySelector("[role=alert]")).not.toBeNull();
  });
});
