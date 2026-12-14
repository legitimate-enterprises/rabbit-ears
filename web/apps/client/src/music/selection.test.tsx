import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, renderApp } from "../test-support";
import { resetMusic } from "./engine";
import { album, base, page, stubBrowser } from "./test-fixtures";

vi.mock("hls.js", () => ({ default: class {} }));

beforeEach(() => {
  resetMusic();
  calls.length = 0;
  localStorage.clear();
  stubBrowser();
});

describe("selecting albums", () => {
  const lists = `/profiles/${uid(1)}/playlists`;
  const albums = {
    "GET /music/albums": page([album(100, "Aurora"), album(101, "Borealis"), album(102, "Cirrus")]),
    [`GET ${lists}`]: page([{ id: uid(9), name: "Mix", kind: "music", access: "owner" }]),
    [`POST ${lists}/${uid(9)}/entries/batch`]: { entries: [] },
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
    await u.click(within(bar).getByRole("button", { name: "Add to playlist" }));
    await u.click(await screen.findByRole("button", { name: "Mix" }));
    await waitFor(() =>
      expect(calls.find((c) => c.key === `POST ${lists}/${uid(9)}/entries/batch`)?.body).toEqual({
        entries: [100, 101, 102].map((n) => ({ itemId: uid(n) })),
      }),
    );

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
