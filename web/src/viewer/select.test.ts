// Component tests for selection mode in the library grids: the real pages and generated
// client against a mocked API.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../shared/api";
import { boot } from "../app";
import { at, calls, mockFetch, none, root, until } from "../shared/testSupport";
import { uid } from "../api/uid";
import { clickPick } from "./select";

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
const me = (active: number) => ({
  device: { id: uid(1) },
  account: acct(1, "Helga"),
  activeProfileId: uid(active),
  household: { id: uid(1), name: "Helga", adultId: uid(1), createdAt: ts },
  profiles: [acct(1, "Helga"), acct(2, "Jason", "kid")],
});
const page = (items: unknown[]) => ({ items });
const movie = (id: number) => ({
  id: uid(id),
  libraryId: uid(1),
  kind: "movie",
  parsedTitle: `M${id}`,
  addedAt: `2026-01-0${id}T00:00:00Z`,
  createdAt: ts,
  modifiedAt: ts,
});
const base = (active = 1) => ({
  "GET /health": { status: "ok", version: "1.0.0", setupRequired: false },
  "GET /me": me(active),
  [`GET /profiles/${uid(1)}/watch-state`]: page([]),
  [`GET /profiles/${uid(2)}/watch-state`]: page([]),
  [`GET /profiles/${uid(1)}/show-progress`]: page([]),
  [`GET /profiles/${uid(2)}/show-progress`]: page([]),
  "GET /genres": page([]),
  "GET /items": page([movie(3), movie(2), movie(1)]),
  [`PUT /profiles/${uid(1)}/watch-state/batch`]: none,
  "PUT /items/kids-content/batch": none,
});

beforeEach(async () => {
  window.onhashchange = null;
  calls.length = 0;
  document.body.replaceChildren();
  localStorage.clear();
  history.replaceState(null, "", "/");
  location.hash = "";
  await new Promise((r) => setTimeout(r, 0));
  setToken("tok");
});

const button = (r: HTMLElement, label: string) =>
  [...r.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);
const tile = (r: HTMLElement, id: number) =>
  r.querySelector<HTMLElement>(`[data-id="${uid(id)}"]`)!;
const click = (el: Element, init: MouseEventInit = {}) =>
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
const picked = (r: HTMLElement) =>
  [...r.querySelectorAll<HTMLElement>("[aria-selected=true]")].map((t) => t.dataset.id);

async function movies(active = 1) {
  await at("#/movies");
  const r = root();
  await boot(r, { fetch: mockFetch(base(active)) });
  await until(() => tile(r, 1));
  return r;
}

describe("selection mode", () => {
  it("toggles by click, takes a range by Shift-click, and marks the selection in one request", async () => {
    const r = await movies();
    expect(r.querySelector<HTMLElement>(".selbar")!.hidden).toBe(true);
    button(r, "Select")!.click();
    expect(r.querySelector<HTMLElement>(".selbar")!.hidden).toBe(false);
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    tile(r, 3).dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    click(tile(r, 1), { shiftKey: true });
    expect(picked(r)).toEqual([uid(3), uid(2), uid(1)]);
    click(tile(r, 2));
    expect(r.querySelector(".selbar [role=status]")!.textContent).toBe("2 selected");
    button(r, "Mark watched")!.click();
    await until(() => calls.find((c) => c.key === `PUT /profiles/${uid(1)}/watch-state/batch`));
    expect(calls.find((c) => c.key === `PUT /profiles/${uid(1)}/watch-state/batch`)!.body).toEqual({
      itemIds: [uid(3), uid(1)],
      watched: true,
    });
  });

  it("selects every loaded item with Cmd-A and leaves with Escape", async () => {
    const r = await movies();
    const old = button(r, "Select")!;
    old.click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", metaKey: true }));
    expect(picked(r)).toEqual([uid(3), uid(2), uid(1)]);
    button(r, "Not kids' content")!.click();
    await until(() => calls.find((c) => c.key === "PUT /items/kids-content/batch"));
    expect(calls.find((c) => c.key === "PUT /items/kids-content/batch")!.body).toEqual({
      itemIds: [uid(3), uid(2), uid(1)],
      kidsContent: false,
    });
    await until(() => button(document.body, "Select") !== old);
    const s = document.body;
    button(s, "Select")!.click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(s.querySelector<HTMLElement>(".selbar")!.hidden).toBe(true);
    expect(picked(s)).toEqual([]);
  });

  it("leaves Cmd-A to a text field while selecting", async () => {
    const r = await movies();
    button(r, "Select")!.click();
    const field = r.appendChild(document.createElement("input"));
    const ev = new KeyboardEvent("keydown", {
      key: "a",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    field.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(picked(r)).toEqual([]);
  });

  it("puts Select at the end of the title row, hides it while selecting, and leaves by the bar's Done", async () => {
    const r = await movies();
    const select = button(r, "Select")!;
    expect(select.parentElement!.matches(".titlerow")).toBe(true);
    expect(select.previousElementSibling!.matches(".grow")).toBe(true);
    expect(select.nextElementSibling).toBeNull();
    expect(r.querySelector(".ctl")!.textContent).not.toContain("Select");
    select.click();
    expect(select.hidden).toBe(true);
    expect(r.querySelector<HTMLElement>(".selbar")!.hidden).toBe(false);
    const done = button(r, "Done")!;
    done.focus();
    done.click();
    expect(select.hidden).toBe(false);
    expect(r.querySelector<HTMLElement>(".selbar")!.hidden).toBe(true);
    expect(document.activeElement).toBe(select);
  });

  it("starts selecting with a tile picked from the checkbox beside its link", async () => {
    const r = await movies();
    await until(() => tile(r, 2).nextElementSibling);
    const box = tile(r, 2).nextElementSibling as HTMLButtonElement;
    expect(box.tagName).toBe("BUTTON");
    expect(box.getAttribute("aria-label")).toBe("Select M2");
    expect(tile(r, 2).contains(box)).toBe(false);
    box.click();
    expect(picked(r)).toEqual([uid(2)]);
    expect(r.querySelector<HTMLElement>(".selbar")!.hidden).toBe(false);
    expect(button(r, "Select")!.hidden).toBe(true);
    expect(document.activeElement).toBe(tile(r, 2));
    click(tile(r, 1), { shiftKey: true });
    expect(picked(r)).toEqual([uid(2), uid(1)]);
  });

  it("toggles on Cmd- or Ctrl-click and takes a Shift range without opening a tab or selecting text", async () => {
    const r = await movies();
    button(r, "Select")!.click();
    for (const init of [{ metaKey: true }, { ctrlKey: true }]) {
      const ev = new MouseEvent("click", { bubbles: true, cancelable: true, ...init });
      tile(r, 3).dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
    }
    expect(picked(r)).toEqual([]);
    click(tile(r, 2), { metaKey: true });
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, shiftKey: true });
    tile(r, 1).dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    const shift = new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true });
    tile(r, 1).dispatchEvent(shift);
    expect(shift.defaultPrevented).toBe(true);
    expect(picked(r)).toEqual([uid(2), uid(1)]);
  });

  it("leaves modifier clicks on tiles to the browser outside selection mode", async () => {
    const r = await movies();
    const untouched = () => {
      for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }]) {
        let prevented: boolean | undefined;
        // Stops jsdom following the link once the page's handlers have run.
        window.addEventListener(
          "click",
          (e) => ((prevented = e.defaultPrevented), e.preventDefault()),
          { once: true },
        );
        tile(r, 2).dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true, ...init }),
        );
        expect(prevented).toBe(false);
      }
      const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, shiftKey: true });
      tile(r, 2).dispatchEvent(down);
      expect(down.defaultPrevented).toBe(false);
      expect(picked(r)).toEqual([]);
    };
    untouched();
    button(r, "Select")!.click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    untouched();
  });

  it("offers a kid only marking watched", async () => {
    const r = await movies(2);
    button(r, "Select")!.click();
    const bar = r.querySelector(".selbar")!;
    expect([...bar.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Mark watched",
      "Mark unwatched",
      "Done",
    ]);
  });

  it("adds a selection of albums to a playlist in one request", async () => {
    await at("#/music");
    const r = root();
    const album = (id: number) => ({
      id: uid(id),
      libraryId: uid(3),
      artistId: uid(50),
      artistName: "Radiohead",
      title: `A${id}`,
      songCount: 1,
      durationMs: 1,
      lossless: true,
      genres: [],
      addedAt: ts,
    });
    await boot(r, {
      fetch: mockFetch({
        ...base(),
        "GET /music/albums": page([album(100), album(101)]),
        [`GET /profiles/${uid(1)}/playlists`]: page([
          { id: uid(9), name: "Mix", kind: "music", itemCount: 0, durationMs: 0, createdAt: ts },
        ]),
        [`POST /profiles/${uid(1)}/playlists/${uid(9)}/entries/batch`]: none,
      }),
    });
    await until(() => tile(r, 101));
    button(r, "Select")!.click();
    expect(button(r, "Mark watched")).toBeUndefined();
    click(tile(r, 101));
    click(tile(r, 100));
    button(r, "Add to playlist")!.click();
    await until(() => button(document.body, "Mix"));
    button(document.body, "Mix")!.click();
    await until(() =>
      calls.find((c) => c.key === `POST /profiles/${uid(1)}/playlists/${uid(9)}/entries/batch`),
    );
    expect(
      calls.find((c) => c.key === `POST /profiles/${uid(1)}/playlists/${uid(9)}/entries/batch`)!
        .body,
    ).toEqual({ entries: [{ itemId: uid(100) }, { itemId: uid(101) }] });
  });

  it("puts nothing from YouTube in a playlist", async () => {
    await at("#/youtube?view=channels");
    const r = root();
    const channel = (id: number) => ({
      id: uid(id),
      libraryId: uid(5),
      title: `C${id}`,
      videoCount: 1,
      unwatchedCount: 0,
      addedAt: ts,
    });
    await boot(r, {
      fetch: mockFetch({ ...base(), "GET /youtube/channels": page([channel(40)]) }),
    });
    await until(() => tile(r, 40));
    button(r, "Select")!.click();
    expect(button(r, "Add to playlist")).toBeUndefined();
    expect(button(r, "Add to station")).toBeUndefined();
    expect(button(r, "Kids' content")).toBeDefined();
  });
});

describe("clickPick", () => {
  const order = ["a", "b", "c", "d", "e"];
  /** Applies clicks, [id, shift], in turn from a starting selection and anchor. */
  const run = (clicks: [string, boolean][], start: string[] = [], anchor?: string) => {
    const s = clicks.reduce((s, [id, shift]) => clickPick(order, s.picked, s.anchor, id, shift), {
      picked: new Set(start) as ReadonlySet<string>,
      anchor,
    });
    return { picked: [...s.picked].sort(), anchor: s.anchor };
  };

  it("toggles the clicked item and anchors there", () => {
    expect(run([["b", false]])).toEqual({ picked: ["b"], anchor: "b" });
    expect(
      run([
        ["b", false],
        ["b", false],
      ]),
    ).toEqual({ picked: [], anchor: "b" });
  });

  it("adds the run from the anchor forward and keeps the anchor", () => {
    expect(
      run([
        ["b", false],
        ["d", true],
      ]),
    ).toEqual({ picked: ["b", "c", "d"], anchor: "b" });
  });

  it("adds the run from the anchor backward and keeps the anchor", () => {
    expect(
      run([
        ["d", false],
        ["b", true],
      ]),
    ).toEqual({ picked: ["b", "c", "d"], anchor: "d" });
  });

  it("ranges from where a later toggle moved the anchor", () => {
    expect(
      run([
        ["b", false],
        ["d", false],
        ["e", true],
      ]),
    ).toEqual({
      picked: ["b", "d", "e"],
      anchor: "d",
    });
  });

  it("takes a Shift-click with no anchor as a plain click", () => {
    expect(run([["c", true]])).toEqual({ picked: ["c"], anchor: "c" });
    expect(run([["c", true]], ["c"])).toEqual({ picked: [], anchor: "c" });
  });

  it("adds a range to a disjoint selection without dropping or toggling what it already holds", () => {
    expect(run([["e", true]], ["a", "d"], "c")).toEqual({
      picked: ["a", "c", "d", "e"],
      anchor: "c",
    });
  });

  it("takes a Shift-click as a plain click once the anchor is no longer listed", () => {
    expect(run([["c", true]], ["a"], "z")).toEqual({ picked: ["a", "c"], anchor: "c" });
  });
});
