// The admin's What's new page over a stand-in changelog-server.json.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { boot } from "../app";
import { setToken } from "../shared/api";
import { uid } from "../api/uid";
import { mockFetch, root as newRoot, until } from "../shared/testSupport";
import type { Entry } from "../shared/changelog";

const log = vi.hoisted((): Entry[] => []);
vi.mock("../shared/changelog", async (real) => ({
  ...(await real<typeof import("../shared/changelog")>()),
  serverChangelog: log,
}));

const ts = "2026-01-01T00:00:00Z";
const ada = {
  id: uid(1),
  kind: "adult",
  name: "Ada",
  isAdmin: true,
  householdId: uid(1),
  hasPin: false,
  pinLocked: false,
  pending: false,
  filterMode: "ratings",
  createdAt: ts,
  modifiedAt: ts,
};
const fetch = mockFetch({
  "GET /health": { status: "ok", version: "1.2.3", setupRequired: false, serverName: "Den" },
  "GET /me": {
    device: { id: uid(9) },
    account: ada,
    activeProfileId: uid(1),
    household: { id: uid(1), name: "Ada", adultId: uid(1), createdAt: ts },
    profiles: [ada],
  },
  "GET /attention": { identity: 0, unstreamable: 0, missing: 0, failed: 0 },
});

let root: HTMLElement;
const open = async () => {
  location.hash = "#/admin/whats-new";
  await boot(root, { fetch });
  await until(() => root.querySelector("main h1"));
};

beforeEach(() => {
  log.length = 0;
  document.body.replaceChildren();
  root = newRoot();
  setToken("t");
});

describe("what's new", () => {
  it("is the nav's last item, after Settings", async () => {
    await open();
    const links = [...root.querySelectorAll("aside nav a")];
    expect(links.map((a) => a.textContent).slice(-2)).toEqual(["Settings", "What's new"]);
    expect(links.at(-1)!.getAttribute("href")).toBe("#/admin/whats-new");
    expect(links.at(-1)!.getAttribute("aria-current")).toBe("page");
  });

  it("states the server's version and shows each entry newest first, its date spelled out", async () => {
    log.push(
      { date: "2026-12-05", changes: ["Stations start faster.", "Scans skip hidden folders."] },
      { date: "2026-11-20", changes: ["Logs filter by platform."] },
    );
    await open();
    const main = root.querySelector("main")!;
    expect(main.querySelector(".head h1")!.textContent).toBe("What's new");
    expect(main.querySelector(".head .sub")!.textContent).toBe("This server is 1.2.3");
    const cards = [...main.querySelectorAll("section.group")];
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
    await open();
    const main = root.querySelector("main")!;
    expect(main.querySelector("section.group")).toBeNull();
    expect(main.querySelector("p.sub")!.textContent).toBe("Nothing here yet.");
  });
});
