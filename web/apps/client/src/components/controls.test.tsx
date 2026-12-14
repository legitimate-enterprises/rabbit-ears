import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Controls, parseState, useControls, writeQuery, type Spec } from "./controls";

const spec: Spec = {
  list: "movies",
  toggles: [
    ["unwatched", "Unwatched"],
    ["inProgress", "In progress"],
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
  pick2: {
    key: "for",
    label: "For",
    any: "Anyone",
    options: [
      ["kids", "Kids"],
      ["adults", "Adults"],
    ],
  },
  sorts: [
    ["Recently added", "Recently added"],
    ["Title", "Title"],
  ],
};
const q = (s: string) => new URLSearchParams(s);

describe("parseState", () => {
  it("reads independent flags and the picks from the query, and combines them", () => {
    const s = parseState(spec, q("unwatched=1&genre=g2&for=kids"), null);
    expect([...s.on]).toEqual(["unwatched"]);
    expect([s.pick, s.pick2, s.sort]).toEqual(["g2", "kids", "Recently added"]);
    expect([...parseState(spec, q("unwatched=1&inProgress=1"), null).on]).toEqual([
      "unwatched",
      "inProgress",
    ]);
  });

  it("ignores a pick or a sort the list does not offer, and a flag that is not 1", () => {
    const s = parseState(spec, q("genre=nope&for=all&sort=Bogus&unwatched=0"), null);
    expect([s.on.size, s.pick, s.pick2, s.sort]).toEqual([
      0,
      undefined,
      undefined,
      "Recently added",
    ]);
  });

  it("defaults to the first sort, then the remembered one, and the query wins", () => {
    expect(parseState(spec, q(""), null).sort).toBe("Recently added");
    expect(parseState(spec, q(""), "Title").sort).toBe("Title");
    expect(parseState(spec, q("sort=Recently added"), "Title").sort).toBe("Recently added");
    expect(parseState(spec, q(""), "Bogus").sort).toBe("Recently added");
  });
});

describe("writeQuery", () => {
  it("writes flags, picks and a non-default sort, and removes what is off or default", () => {
    const on = parseState(spec, q("unwatched=1&genre=g1&sort=Title&view=x&shown=40"), null);
    expect(
      writeQuery(spec, on, q("unwatched=1&genre=g1&sort=Title&view=x&shown=40")).toString(),
    ).toBe("unwatched=1&genre=g1&sort=Title&view=x");
    const cleared = { on: new Set<string>(), sort: "Recently added" };
    expect(
      writeQuery(spec, cleared, q("unwatched=1&genre=g1&for=kids&sort=Title&view=x")).toString(),
    ).toBe("view=x");
  });
});

function List() {
  const { state, change } = useControls(spec, "p1");
  return (
    <>
      <Controls spec={spec} state={state} change={change} />
      <output>{`${[...state.on]}|${state.pick}|${state.pick2}|${state.sort}`}</output>
    </>
  );
}
const open = (at = "/movies") =>
  render(
    <MemoryRouter initialEntries={[at]}>
      <List />
    </MemoryRouter>,
  );

beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, "", "/movies");
});

describe("Controls", () => {
  it("counts every flag and pick toward Filter and Clear drops them but keeps the sort", async () => {
    const user = userEvent.setup();
    open();
    await user.click(screen.getByRole("button", { name: "Unwatched" }));
    await user.click(screen.getByRole("button", { name: /^Genre/ }));
    await user.click(screen.getByRole("menuitemradio", { name: "Drama" }));
    await user.click(screen.getByRole("button", { name: /^Sort:/ }));
    await user.click(screen.getByRole("menuitemradio", { name: "Title" }));
    expect(screen.getByRole("button", { name: "Filter, 2 on" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Genre: Drama/ })).toBeTruthy();
    expect(location.search).toBe("?unwatched=1&genre=g2&sort=Title");
    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByRole("button", { name: "Filter" })).toBeTruthy();
    expect(location.search).toBe("?sort=Title");
    expect(screen.getByRole("status").textContent).toBe("|undefined|undefined|Title");
  });

  it("keeps a second pick's own value beside the first, each opening on its own in the Filter menu", async () => {
    const user = userEvent.setup();
    open("/movies");
    await user.click(screen.getByRole("button", { name: "Filter" }));
    const menu = () => document.querySelector<HTMLElement>('[role=menu][aria-label="Filter"]')!;
    await user.click(within(menu()).getByRole("menuitem", { name: /^For/ }));
    await user.click(within(menu()).getByRole("menuitemradio", { name: "Kids" }));
    await user.click(within(menu()).getByRole("menuitem", { name: /^Genre/ }));
    await user.click(within(menu()).getByRole("menuitemradio", { name: "Comedy" }));
    expect(location.search).toBe("?for=kids&genre=g1");
    expect(screen.getByRole("button", { name: "Filter, 2 on" })).toBeTruthy();
    await user.click(within(menu()).getByRole("menuitem", { name: "Clear all" }));
    expect(location.search).toBe("");
  });

  it("works with storage blocked, falling back to the query alone", async () => {
    const user = userEvent.setup();
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      open();
      await user.click(screen.getByRole("button", { name: /^Sort:/ }));
      await user.click(screen.getByRole("menuitemradio", { name: "Title" }));
      expect(location.search).toBe("?sort=Title");
      expect(screen.getByRole("status").textContent).toContain("Title");
    } finally {
      get.mockRestore();
      set.mockRestore();
    }
  });

  it("leaves the history as it was: a change replaces the address", async () => {
    const user = userEvent.setup();
    open();
    const before = history.length;
    await user.click(screen.getByRole("button", { name: "Unwatched" }));
    expect(history.length).toBe(before);
  });
});
