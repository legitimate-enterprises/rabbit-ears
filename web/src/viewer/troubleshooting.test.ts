// Preferences > Troubleshooting against a mocked API: its rows, what each action sends,
// and what each clearing removes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getToken, setToken } from "../shared/api";
import { boot } from "../app";
import { type Handler, at, calls, json, mockFetch, none, root, until } from "../shared/testSupport";
import { uid } from "../api/uid";
import { reporter } from "./report";

// Enough codecs that the capability JSON alone passes the 4000 characters a report keeps.
const snap = {
  decoder: {
    protocols: ["hls"],
    containers: ["mp4"],
    videoCodecs: [
      {
        codec: "h264",
        hardware: true,
        maxWidth: 3840,
        maxHeight: 2160,
        maxFrameRate: 60,
        maxBitDepth: 8,
      },
      {
        codec: "hevc",
        hardware: true,
        maxWidth: 1920,
        maxHeight: 1080,
        maxFrameRate: 30,
        maxBitDepth: 10,
      },
    ],
    audioCodecs: Array.from({ length: 300 }, (_, i) => `codec-${i}`),
    subtitleFormats: ["webvtt"],
  },
  display: { width: 2560, height: 1440, refreshRate: 60, hdrFormats: ["hdr10"] },
  audioRoute: { channels: 6, passthroughCodecs: [] },
  network: { discoveredLocally: true, metered: false, lowData: false, vpn: false, auto: true },
};
vi.mock("./device", async (real) => ({
  ...(await real<typeof import("./device")>()),
  deviceSnapshot: async () => snap,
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
const me = (active = 1) => ({
  device: { id: uid(7), name: "Helga's browser", platform: "web" },
  account: acct(1, "Helga"),
  activeProfileId: uid(active),
  household: { id: uid(1), name: "The Helgas", adultId: uid(1), createdAt: ts },
  profiles: [acct(1, "Helga"), acct(2, "Jason", "kid")],
});
const routes = (extra: Record<string, Handler | unknown> = {}) => ({
  "GET /health": { status: "ok", version: "1.2.3", serverName: "Den", setupRequired: false },
  "GET /me": me(),
  "GET /friend-requests": { incoming: [], outgoing: [] },
  "POST /client-errors": none,
  "POST /auth/sign-out": none,
  ...extra,
});
const button = (r: ParentNode, label: string) =>
  [...r.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.startsWith(label),
  );
const open = async (extra: Record<string, Handler | unknown> = {}) => {
  await at("#/preferences/troubleshooting");
  const r = root();
  await boot(r, { fetch: mockFetch(routes(extra)) });
  await until(() => button(r, "Send to server log"));
  return r;
};

beforeEach(async () => {
  window.onhashchange = null;
  calls.length = 0;
  document.body.replaceChildren();
  localStorage.clear();
  setToken("tok");
  history.replaceState(null, "", "/");
  location.hash = "";
  await new Promise((r) => setTimeout(r, 0));
});
afterEach(() => vi.restoreAllMocks());

describe("troubleshooting", () => {
  it("is the last section of an adult's Preferences and no kid's", async () => {
    const r = await open();
    const cats = [...r.querySelectorAll("nav[aria-label='Preferences sections'] a.cat")];
    expect(cats.at(-1)!.textContent).toBe("Troubleshooting");
    expect(cats.at(-2)!.textContent).toBe("What's new");

    document.body.replaceChildren();
    window.onhashchange = null;
    await at("#/preferences/troubleshooting");
    const kid = root();
    await boot(kid, {
      fetch: mockFetch(routes({ "GET /me": me(2), "GET /items": { items: [] } })),
    });
    await until(() => kid.querySelector(".prefs"));
    expect(location.hash).toBe("#/preferences/playback");
    expect(kid.textContent).not.toContain("Troubleshooting");
  });

  it("shows what the browser knows, and no other person", async () => {
    reporter.report("details", new Error("boom"));
    const r = await open();
    await until(() => r.textContent?.includes("2560"));
    const t = r.querySelector(".pane")!.textContent!;
    for (const s of [
      "1.2.3",
      "Den",
      location.origin,
      `Helga's browser (${uid(7)})`,
      "The Helgas",
      "Home network",
      "h264 3840×2160",
      "hdr10",
      "6 channels",
      "details: boom",
    ])
      expect(t).toContain(s);
    expect(t).not.toContain("Jason");
    expect(t).not.toContain("Clear all local data");
  });

  it("sends the page to the server log as a troubleshooting report cut to 4000 characters", async () => {
    const r = await open();
    await until(() => r.textContent?.includes("2560"));
    calls.length = 0;
    button(r, "Send to server log")!.click();
    await until(() => r.textContent?.includes("Sent to your server"));
    const c = calls.find((c) => c.key === "POST /client-errors")!;
    const b = c.body as { appVersion: string; entries: Record<string, string>[] };
    expect(b.appVersion).toBe("1.2.3");
    expect(b.entries).toHaveLength(1);
    expect(b.entries[0]).toMatchObject({
      level: "troubleshooting",
      context: "troubleshooting",
      message: "Troubleshooting details",
    });
    expect(b.entries[0].detail).toHaveLength(4000);
    expect(b.entries[0].detail).toContain("Server version: 1.2.3");
  });

  it("shows the server's refusal to a report", async () => {
    const r = await open({
      "POST /client-errors": () => json({ code: "too_many_requests", message: "Slow down." }, 429),
    });
    button(r, "Send to server log")!.click();
    await until(() => r.textContent?.includes("Slow down."));
    expect(r.textContent).not.toContain("Sent to your server");
  });

  it("copies the page as text", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const r = await open();
    await until(() => r.textContent?.includes("2560"));
    button(r, "Copy details")!.click();
    await until(() => writeText.mock.calls.length);
    expect((writeText.mock.calls[0] as unknown as string[])[0]).toContain("Server version: 1.2.3");
    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it("asks before clearing cached data, then drops the cache and starts again from /me", async () => {
    localStorage.setItem("rabbit-ears.sections", '["movies"]');
    localStorage.setItem("rabbit-ears.volume", "0.5");
    const r = await open();
    button(r, "Clear cached data")!.click();
    const d = document.querySelector(".dialog")!;
    expect(d.querySelector("h1")!.textContent).toBe("Clear cached data?");
    expect(d.textContent).toContain("You stay signed in, and your preferences stay.");
    button(d, "Cancel")!.click();
    expect(localStorage.getItem("rabbit-ears.sections")).toBe('["movies"]');
    expect(document.querySelector(".dialog")).toBeNull();

    button(r, "Clear cached data")!.click();
    calls.length = 0;
    button(document.querySelector(".dialog")!, "Clear")!.click();
    await until(() => calls.some((c) => c.key === "GET /me"));
    expect(localStorage.getItem("rabbit-ears.sections")).toBeNull();
    expect(localStorage.getItem("rabbit-ears.volume")).toBe("0.5");
    expect(getToken()).toBe("tok");
    expect(location.hash).toBe("#/");
    expect(calls.map((c) => c.key)).not.toContain("POST /auth/sign-out");
  });

  it("calls out the reset above what it removes", async () => {
    const r = await open();
    const row = button(r, "Reset")!.closest(".row")!;
    expect(row.querySelector(".warn")!.textContent).toBe(
      "Nuke everything; the factory reset button.",
    );
    expect(row.querySelector(".sub")!.textContent).toBe(
      "Removes everything this browser keeps, then signs out.",
    );
  });

  it("needs a connection to clear cached data, but not to reset", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const r = await open();
    const clear = button(r, "Clear cached data")!;
    expect(clear.disabled).toBe(true);
    expect(clear.closest(".row")!.textContent).toContain("Needs a connection to your server");
    expect(button(r, "Reset")!.disabled).toBe(false);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    expect(clear.disabled).toBe(false);
  });

  it("resets by removing everything kept here and signing out", async () => {
    const r = await open();
    // After boot: the audio element writes the volume it starts at back to storage.
    localStorage.setItem("rabbit-ears.volume", "0.5");
    sessionStorage.setItem("x", "y");
    button(r, "Reset")!.click();
    const d = document.querySelector(".dialog")!;
    expect(d.querySelector("h1")!.textContent).toBe("Reset this browser?");
    expect(d.textContent).toContain("signs out");
    button(d, "Reset")!.click();
    await until(() => calls.some((c) => c.key === "POST /auth/sign-out"));
    await until(() => getToken() === undefined);
    expect(Object.keys(localStorage)).toEqual([]);
    expect(sessionStorage.length).toBe(0);
  });
});
