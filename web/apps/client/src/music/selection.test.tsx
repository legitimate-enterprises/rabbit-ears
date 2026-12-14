import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, renderApp } from "../test-support";
import { resetMusic } from "./engine";
import { album, base, page, stubBrowser } from "./test-fixtures";
import { clickPick } from "./selection";

vi.mock("hls.js", () => ({ default: class {} }));
// Records what the bar would add, as the playlists batch's components do.
vi.mock("./seams", () => ({
  AddToPlaylist: () => null,
  AddToStation: () => null,
  NewPlaylist: () => null,
  AddAllToPlaylist: ({ ids, disabled }: { ids: string[]; disabled?: boolean }) => (
    <button disabled={disabled} data-ids={ids.join()}>
      Add to playlist
    </button>
  ),
  AddAllToStation: () => null,
}));

beforeEach(() => {
  resetMusic();
  calls.length = 0;
  localStorage.clear();
  stubBrowser();
});

describe("clickPick", () => {
  const order = ["a", "b", "c", "d"];
  it("toggles one and anchors there", () => {
    const one = clickPick(order, new Set(), undefined, "b", false);
    expect([...one.picked]).toEqual(["b"]);
    expect(one.anchor).toBe("b");
    expect([...clickPick(order, one.picked, one.anchor, "b", false).picked]).toEqual([]);
  });
  it("adds the run from the anchor through the click on Shift, keeping the anchor", () => {
    const r = clickPick(order, new Set(["d"]), "d", "b", true);
    expect([...r.picked].sort()).toEqual(["b", "c", "d"]);
    expect(r.anchor).toBe("d");
  });
  it("treats a Shift-click without a listed anchor as a plain click", () => {
    expect([...clickPick(order, new Set(), "gone", "c", true).picked]).toEqual(["c"]);
  });
});

describe("selecting albums", () => {
  const albums = {
    "GET /music/albums": page([album(100, "Aurora"), album(101, "Borealis"), album(102, "Cirrus")]),
  };
  const names = () => [...document.querySelectorAll(".grid b")].map((b) => b.textContent);
  const selected = () =>
    [...document.querySelectorAll(".seltile")]
      .filter((t) => t.getAttribute("aria-selected") === "true")
      .map((t) => t.querySelector("b")!.textContent);

  it("enters from a tile's checkbox, picks without opening, ranges on Shift, and leaves on Escape", async () => {
    renderApp("/music", { ...base(), ...albums });
    const u = userEvent.setup();
    await screen.findByRole("link", { name: /Aurora/ });
    // A hidden bar has no accessible name.
    expect(document.querySelector<HTMLElement>(".selbar")!.hidden).toBe(true);

    await u.click(screen.getByRole("button", { name: "Select Aurora" }));
    const bar = screen.getByRole("toolbar", { name: "Selection" });
    expect(within(bar).getByRole("status").textContent).toBe("1 selected");
    expect(selected()).toEqual(["Aurora"]);
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(document.querySelector<HTMLElement>("button.inbar")!.hidden).toBe(true);

    // A click picks the tile and goes nowhere.
    await u.click(screen.getByRole("link", { name: /Borealis/ }));
    expect(location.pathname).toBe("/music");
    expect(selected()).toEqual(["Aurora", "Borealis"]);
    fireEvent.click(screen.getByRole("link", { name: /Cirrus/ }), { shiftKey: true });
    expect(selected()).toEqual(["Aurora", "Borealis", "Cirrus"]);
    expect(
      within(bar).getByRole("button", { name: "Add to playlist" }).getAttribute("data-ids"),
    ).toBe([100, 101, 102].map(uid).join());

    await u.keyboard("{Escape}");
    expect(bar.hidden).toBe(true);
    expect(selected()).toEqual([]);
    expect(names()).toEqual(["Aurora", "Borealis", "Cirrus"]);
  });

  it("enters from the Select button, picks all on Cmd-A, and Done leaves", async () => {
    renderApp("/music", { ...base(), ...albums });
    const u = userEvent.setup();
    await screen.findByRole("link", { name: /Aurora/ });
    await u.click(screen.getByRole("button", { name: "Select" }));
    const bar = screen.getByRole("toolbar", { name: "Selection" });
    expect(within(bar).getByRole("status").textContent).toBe("0 selected");
    expect(within(bar).getByRole("button", { name: "Add to playlist" })).toHaveProperty(
      "disabled",
      true,
    );
    await u.keyboard("{Meta>}a{/Meta}");
    await waitFor(() => expect(within(bar).getByRole("status").textContent).toBe("3 selected"));
    await u.click(within(bar).getByRole("button", { name: "Done" }));
    expect(bar.hidden).toBe(true);
    expect(document.querySelector<HTMLElement>("button.inbar")!.hidden).toBe(false);
  });
});
