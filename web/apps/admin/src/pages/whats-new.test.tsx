// The admin's What’s new page over a stand-in changelog-server.json.
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Entry } from "@rabbit-ears/core/changelog";
import { renderAdmin, shell } from "../test-support";

const log = vi.hoisted((): Entry[] => []);
vi.mock("@rabbit-ears/web-ui", async (real) => ({
  ...(await real<typeof import("@rabbit-ears/web-ui")>()),
  serverChangelog: log,
}));

beforeEach(() => void (log.length = 0));

describe("what's new", () => {
  it("is the nav's last item, after Settings", async () => {
    renderAdmin("/whats-new", shell());
    await screen.findByRole("heading", { name: "What’s new" });
    const links = screen.getAllByRole("link", { hidden: false }).filter((a) => a.closest("nav"));
    expect(links.map((a) => a.textContent).slice(-2)).toEqual(["Settings", "What’s new"]);
    expect(links.at(-1)!.getAttribute("href")).toBe("/admin/whats-new");
    expect(links.at(-1)!.getAttribute("aria-current")).toBe("page");
  });

  it("states the server's version and shows each entry newest first, its date spelled out", async () => {
    log.push(
      { date: "2026-12-05", changes: ["Stations start faster.", "Scans skip hidden folders."] },
      { date: "2026-11-20", changes: ["Logs filter by platform."] },
    );
    renderAdmin("/whats-new", shell());
    await screen.findByRole("heading", { name: "What’s new" });
    expect(screen.getByText("This server is 1.2.3")).toBeTruthy();
    const cards = screen.getAllByRole("region");
    expect(cards.map((c) => c.querySelector("h2")!.textContent)).toEqual([
      "December 5, 2026",
      "November 20, 2026",
    ]);
    expect(
      cards.map((c) => [...c.querySelectorAll("ul > li")].map((li) => li.textContent)),
    ).toEqual([
      ["Stations start faster.", "Scans skip hidden folders."],
      ["Logs filter by platform."],
    ]);
  });

  it("says nothing is here yet for an empty changelog", async () => {
    renderAdmin("/whats-new", shell());
    expect((await screen.findByText("Nothing here yet.")).className).toBe("sub");
    expect(screen.queryAllByRole("region")).toEqual([]);
  });
});
