// A list's control line on its own: check tags, the single-value pick, Clear,
// the Filter menu and Sort, against the hash and this browser's storage.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { controls, type Spec } from "./controls";
import type { Ctx } from "./data";

const ctx = (id = "p1") => ({ profile: { id } }) as unknown as Ctx;
const spec: Spec = {
  list: "movies",
  toggles: [
    ["unwatched", "Unwatched"],
    ["inProgress", "In progress"],
    ["favorites", "Favorites"],
  ],
  pick: {
    key: "genre",
    label: "Genre",
    any: "Any genre",
    options: [
      ["g1", "Comedy"],
      ["g2", "Drama"],
    ],
  },
  sorts: [
    ["Recently added", "Recently added"],
    ["Title", "Title"],
  ],
};
const mount = (hash = "#/movies", c = ctx()) => {
  history.replaceState(null, "", hash);
  const change = vi.fn();
  const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
  const out = controls(c, spec, q, change);
  document.body.append(out.line);
  return { ...out, change, r: out.line };
};
const tag = (r: HTMLElement, name: string) =>
  [...r.querySelectorAll<HTMLElement>(".fcs > button")].find((b) => b.textContent === name)!;
const button = (r: HTMLElement, cls: string) => r.querySelector<HTMLElement>(`button.${cls}`)!;
const menuOf = (b: HTMLElement) => b.parentElement!.querySelector<HTMLElement>("[role=menu]")!;
const rows = (m: HTMLElement) => [...m.querySelectorAll<HTMLElement>("[role^=menuitem]")];
const row = (m: HTMLElement, name: string) =>
  rows(m).find((e) => e.querySelector(".grow")!.textContent === name)!;
const key = (k: string) =>
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));

beforeEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("filters", () => {
  it("read independent flags and the pick from the hash, and combine", () => {
    const { r, state } = mount("#/movies?unwatched=1&favorites=1&genre=g2&kids=1");
    expect([...state.on]).toEqual(["unwatched", "favorites"]);
    expect(state.pick).toBe("g2");
    expect(tag(r, "Unwatched").getAttribute("aria-pressed")).toBe("true");
    expect(tag(r, "In progress").getAttribute("aria-pressed")).toBe("false");
    expect(button(r, "pk").textContent).toBe("Genre: Drama");
    expect(button(r, "fbtn").textContent).toBe("Filter3");
    expect(button(r, "fbtn").getAttribute("aria-label")).toBe("Filter, 3 on");
    expect(button(r, "clr").hidden).toBe(false);
  });

  it("ignore a pick the list does not offer", () => {
    const { r, state } = mount("#/movies?genre=nope");
    expect(state.pick).toBeUndefined();
    expect(button(r, "pk").textContent).toBe("Genre");
    expect(button(r, "clr").hidden).toBe(true);
  });

  it("toggle into the hash without a history entry, and Clear resets them but not the sort", () => {
    const { r, state, change } = mount("#/movies?sort=Title");
    const entries = history.length;
    tag(r, "In progress").click();
    tag(r, "Unwatched").click();
    expect(location.hash).toBe("#/movies?sort=Title&inProgress=1&unwatched=1");
    expect(change).toHaveBeenCalledTimes(2);
    expect(history.length).toBe(entries);
    button(r, "clr").click();
    expect(state.on.size).toBe(0);
    expect(location.hash).toBe("#/movies?sort=Title");
    expect(button(r, "clr").hidden).toBe(true);
  });

  it("say so when the redraw a change asks for fails", async () => {
    const { r, change } = mount();
    change.mockRejectedValueOnce(new Error("Server unavailable"));
    tag(r, "Unwatched").click();
    await vi.waitFor(() =>
      expect(document.querySelector(".toast")?.textContent).toBe("Server unavailable"),
    );
  });

  it("start a list over by dropping how many rows it showed", () => {
    const { r } = mount("#/youtube?shown=120");
    tag(r, "Unwatched").click();
    expect(location.hash).toBe("#/youtube?unwatched=1");
  });

  it("pick one value from the pick's menu, and focus returns to its button", () => {
    const { r, state } = mount();
    const pk = button(r, "pk");
    pk.click();
    const m = menuOf(pk);
    expect(rows(m).map((e) => e.textContent)).toEqual(["Any genre", "Comedy", "Drama"]);
    expect(document.activeElement).toBe(rows(m)[0]);
    row(m, "Comedy").click();
    expect(state.pick).toBe("g1");
    expect(m.hidden).toBe(true);
    expect(document.activeElement).toBe(pk);
    expect(pk.textContent).toBe("Genre: Comedy");
    expect(location.hash).toBe("#/movies?genre=g1");
    pk.click();
    expect(row(menuOf(pk), "Comedy").getAttribute("aria-checked")).toBe("true");
    row(menuOf(pk), "Any genre").click();
    expect(location.hash).toBe("#/movies");
  });
});

describe("the Filter menu", () => {
  it("toggles as checkbox rows and stays open, with a Genre sub-level and Clear all", () => {
    const { r, state } = mount();
    const f = button(r, "fbtn");
    f.click();
    const m = menuOf(f);
    expect(rows(m).map((e) => e.getAttribute("role"))).toEqual([
      "menuitemcheckbox",
      "menuitemcheckbox",
      "menuitemcheckbox",
      "menuitem",
    ]);
    row(m, "Favorites").click();
    expect(m.hidden).toBe(false);
    expect(state.on.has("favorites")).toBe(true);
    expect(tag(r, "Favorites").getAttribute("aria-pressed")).toBe("true");
    expect(row(m, "Favorites").getAttribute("aria-checked")).toBe("true");
    expect(f.textContent).toBe("Filter1");

    row(m, "Genre").click();
    expect(m.hidden).toBe(false);
    expect(rows(m).map((e) => e.textContent)).toEqual(["Genre", "Any genre", "Comedy", "Drama"]);
    expect(document.activeElement).toBe(rows(m)[0]);
    row(m, "Drama").click();
    expect(state.pick).toBe("g2");
    expect(m.hidden).toBe(false);
    expect(document.activeElement).toBe(row(m, "Genre"));
    expect(row(m, "Genre").textContent).toBe("GenreDrama");

    row(m, "Clear all").click();
    expect(state.on.size).toBe(0);
    expect(state.pick).toBeUndefined();
    expect(m.hidden).toBe(false);
    expect(row(m, "Clear all")).toBeUndefined();
    expect(f.textContent).toBe("Filter");
  });

  it("closes on Escape and returns focus to its button", () => {
    const { r } = mount();
    const f = button(r, "fbtn");
    f.click();
    key("ArrowDown");
    expect(document.activeElement).toBe(rows(menuOf(f))[1]);
    key("Escape");
    expect(menuOf(f).hidden).toBe(true);
    expect(document.activeElement).toBe(f);
  });
});

describe("Sort", () => {
  const sortKey = (id = "p1") => `rabbit-ears.sort.${id}.movies`;

  it("defaults to the first, then this profile's remembered sort, and the hash wins", () => {
    expect(mount().state.sort).toBe("Recently added");
    localStorage.setItem(sortKey("p2"), "Title");
    expect(mount().state.sort).toBe("Recently added");
    localStorage.setItem(sortKey(), "Title");
    expect(mount().state.sort).toBe("Title");
    localStorage.setItem(sortKey(), "Title");
    expect(mount("#/movies?sort=Recently+added").state.sort).toBe("Recently added");
    localStorage.setItem(sortKey(), "Gone");
    expect(mount().state.sort).toBe("Recently added");
  });

  it("writes both the hash and the profile's memory when chosen, focus back on its button", () => {
    const { r, state, change } = mount();
    const s = button(r, "sortb");
    expect(s.getAttribute("aria-label")).toBe("Sort: Recently added");
    s.click();
    row(menuOf(s), "Title").click();
    expect(state.sort).toBe("Title");
    expect(change).toHaveBeenCalledTimes(1);
    expect(location.hash).toBe("#/movies?sort=Title");
    expect(localStorage.getItem(sortKey())).toBe("Title");
    expect(s.textContent).toBe("Sort:Title");
    expect(document.activeElement).toBe(s);
    s.click();
    row(menuOf(s), "Recently added").click();
    expect(location.hash).toBe("#/movies");
    expect(localStorage.getItem(sortKey())).toBe("Recently added");
  });

  it("works with storage blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { r, state } = mount();
    expect(state.sort).toBe("Recently added");
    button(r, "sortb").click();
    row(menuOf(button(r, "sortb")), "Title").click();
    expect(location.hash).toBe("#/movies?sort=Title");
  });
});

describe("a second pick", () => {
  const two: Spec = {
    ...spec,
    pick2: {
      key: "for",
      label: "For",
      any: "Anyone",
      options: [
        ["adults", "Adults"],
        ["kids", "Kids"],
      ],
    },
  };
  const open = (hash: string) => {
    history.replaceState(null, "", hash);
    const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
    const out = controls(ctx(), two, q, vi.fn());
    document.body.append(out.line);
    return out;
  };

  it("keeps its own value in the hash beside the first, and counts toward Filter", () => {
    const { line: r, state } = open("#/movies?genre=g1&for=kids");
    expect([state.pick, state.pick2]).toEqual(["g1", "kids"]);
    const picks = [...r.querySelectorAll<HTMLElement>("button.pk")];
    expect(picks.map((b) => b.textContent)).toEqual(["Genre: Comedy", "For: Kids"]);
    expect(button(r, "fbtn").textContent).toBe("Filter2");
    row(menuOf(picks[1]), "Adults").click();
    expect(state.pick2).toBe("adults");
    expect(location.hash).toBe("#/movies?genre=g1&for=adults");
    row(menuOf(picks[1]), "Anyone").click();
    expect(state.pick2).toBeUndefined();
    expect(location.hash).toBe("#/movies?genre=g1");
  });

  it("opens each in the Filter menu on its own and Clear all drops both", () => {
    const { line: r, state } = open("#/movies?genre=g1&for=kids");
    button(r, "fbtn").click();
    const m = menuOf(button(r, "fbtn"));
    row(m, "For").click();
    expect(rows(m).map((e) => e.textContent)).toEqual(["For", "Anyone", "Adults", "Kids"]);
    row(m, "Adults").click();
    expect(state.pick2).toBe("adults");
    row(m, "Clear all").click();
    expect([state.pick, state.pick2]).toEqual([undefined, undefined]);
  });
});
