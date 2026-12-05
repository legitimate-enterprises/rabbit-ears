// Preferences' What's new section over a stand-in changelog-web.json.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../shared/api";
import { boot } from "../app";
import { at, mockFetch, root, until } from "../shared/testSupport";
import { uid } from "../api/uid";
import type { Entry } from "../shared/changelog";

const log = vi.hoisted((): Entry[] => []);
vi.mock("../shared/changelog", async (real) => ({
  ...(await real<typeof import("../shared/changelog")>()),
  webChangelog: log,
}));

const ts = "2026-01-01T00:00:00Z";
const helga = {
  id: uid(1),
  kind: "adult",
  name: "Helga",
  isAdmin: false,
  hasPin: false,
  pinLocked: false,
  pending: false,
  filterMode: "ratings",
  createdAt: ts,
  modifiedAt: ts,
};
const fetch = mockFetch({
  "GET /health": { status: "ok", version: "1.0.0", setupRequired: false },
  "GET /me": {
    device: { id: uid(1) },
    account: helga,
    activeProfileId: uid(1),
    household: { id: uid(1), name: "Helga", adultId: uid(1), createdAt: ts },
    profiles: [helga],
  },
  "GET /friend-requests": { incoming: [], outgoing: [] },
});

const open = async () => {
  await at("#/preferences/whats-new");
  const r = root();
  await boot(r, { fetch });
  await until(() => r.querySelector(".pane h2"));
  return r;
};

beforeEach(async () => {
  log.length = 0;
  window.onhashchange = null;
  document.body.replaceChildren();
  localStorage.clear();
  setToken("tok");
  await new Promise((r) => setTimeout(r, 0));
});

describe("what's new", () => {
  it("lists each entry newest first under its date", async () => {
    log.push(
      { date: "2026-12-05", changes: ["Home loads faster.", "Search finds people."] },
      { date: "2026-11-20", changes: ["Music remembers shuffle."] },
    );
    const r = await open();
    const entries = [...r.querySelectorAll(".pane .log")];
    expect(entries.map((e) => e.querySelector(".sub")!.textContent)).toEqual([
      "December 5, 2026",
      "November 20, 2026",
    ]);
    expect(
      entries.map((e) => [...e.querySelectorAll("ul > li")].map((li) => li.textContent)),
    ).toEqual([["Home loads faster.", "Search finds people."], ["Music remembers shuffle."]]);
  });

  it("says nothing is here yet for an empty changelog", async () => {
    const r = await open();
    expect(r.querySelector(".pane .log")).toBeNull();
    expect(r.querySelector(".pane p.sub")!.textContent).toBe("Nothing here yet.");
  });
});
