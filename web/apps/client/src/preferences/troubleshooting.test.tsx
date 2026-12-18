// Preferences > Troubleshooting against a mocked API: its rows, what each action sends, and what
// each clearing removes.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reporter, tokens } from "@rabbit-ears/web-ui";
import { uid } from "@rabbit-ears/core/uid";
import { calls, json, me, none, renderApp, shell } from "../test-support";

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
vi.mock("../player/device", async (real) => ({
  ...(await real<typeof import("../player/device")>()),
  deviceSnapshot: async () => snap,
}));

const open = (
  path = "/preferences/troubleshooting",
  routes: Record<string, unknown> = {},
  active = 1,
) =>
  renderApp(
    path,
    shell({
      "GET /health": { status: "ok", version: "1.2.3", serverName: "Den", setupRequired: false },
      "GET /me": () => ({
        ...me(active),
        device: { id: uid(7), name: "Helga's browser", platform: "web" },
        household: {
          id: uid(1),
          name: "The Helgas",
          adultId: uid(1),
          createdAt: "2026-01-01T00:00:00Z",
        },
      }),
      "GET /friend-requests": { incoming: [], outgoing: [] },
      "POST /client-errors": none,
      "POST /auth/sign-out": none,
      ...routes,
    }),
  );

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

describe("troubleshooting", () => {
  it("is the last section of an adult's Preferences and no kid's", async () => {
    open("/preferences");
    const nav = await screen.findByRole("navigation", { name: "Preferences sections" });
    expect(within(nav).getAllByRole("link").at(-1)!.textContent).toBe("Troubleshooting");
  });

  it("gives a kid no Troubleshooting, whatever address they type", async () => {
    open("/preferences/troubleshooting", {}, 2);
    expect(await screen.findByRole("heading", { level: 2, name: "Playback" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Troubleshooting", level: 2 })).toBeNull();
  });

  it("shows what the browser knows, and no other person", async () => {
    reporter.report("details", new Error("boom"));
    open();
    await screen.findByText("2560×1440");
    const text = document.querySelector(".pane")!.textContent!;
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
      expect(text).toContain(s);
    expect(text).not.toContain("Jason");
  });

  it("sends the page to the server log as a troubleshooting report cut to 4000 characters", async () => {
    open();
    await screen.findByText("2560×1440");
    await userEvent.click(screen.getByRole("button", { name: "Send to server log" }));
    expect(await screen.findByText("Sent to your server")).toBeTruthy();
    const b = calls.find((c) => c.key === "POST /client-errors")!.body as {
      appVersion: string;
      entries: Record<string, string>[];
    };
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
    open("/preferences/troubleshooting", {
      "POST /client-errors": () => json({ code: "too_many_requests", message: "Slow down." }, 429),
    });
    await userEvent.click(await screen.findByRole("button", { name: "Send to server log" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Slow down.");
    expect(screen.queryByText("Sent to your server")).toBeNull();
  });

  it("copies the page as text, when the browser can", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      open();
      await screen.findByText("2560×1440");
      await userEvent.click(screen.getByRole("button", { name: "Copy details" }));
      await waitFor(() => expect(writeText).toHaveBeenCalled());
      expect((writeText.mock.calls[0] as unknown as string[])[0]).toContain(
        "Server version: 1.2.3",
      );
      expect(await screen.findByText("Copied")).toBeTruthy();
    } finally {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
  });

  it("offers no Copy without a clipboard", async () => {
    open();
    await screen.findByRole("button", { name: "Send to server log" });
    expect(screen.queryByRole("button", { name: "Copy details" })).toBeNull();
  });

  it("asks before clearing cached data, then starts again from /me and keeps the rest", async () => {
    localStorage.setItem("rabbit-ears.sections", '["tv"]');
    localStorage.setItem("rabbit-ears.volume", "0.5");
    open();
    await screen.findByRole("button", { name: "Clear cached data…" });
    const removed = vi.spyOn(Storage.prototype, "removeItem");
    await userEvent.click(screen.getByRole("button", { name: "Clear cached data…" }));
    const d = await screen.findByRole("dialog", { name: "Clear cached data?" });
    expect(d.textContent).toContain("You stay signed in, and your preferences stay.");
    await userEvent.click(within(d).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(removed).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Clear cached data…" }));
    calls.length = 0;
    await userEvent.click(
      within(await screen.findByRole("dialog", { name: "Clear cached data?" })).getByRole(
        "button",
        { name: "Clear" },
      ),
    );
    await waitFor(() => expect(calls.map((c) => c.key)).toContain("GET /me"));
    expect(removed).toHaveBeenCalledWith("rabbit-ears.sections");
    // The section list is asked for again, and what the server says replaces what was kept.
    await waitFor(() => expect(localStorage.getItem("rabbit-ears.sections")).toBe('["movies"]'));
    expect(localStorage.getItem("rabbit-ears.volume")).toBe("0.5");
    expect(tokens.get()).toBe("tok");
    expect(location.pathname).toBe("/");
    expect(calls.map((c) => c.key)).not.toContain("POST /auth/sign-out");
  });

  it("sets Clear cached data and Reset, in red, in the section below the rule", async () => {
    open();
    const clear = await screen.findByRole("button", { name: "Clear cached data…" });
    const reset = screen.getByRole("button", { name: "Reset…" });
    const dangers = clear.closest(".dangers")!;
    expect(dangers).toBeTruthy();
    expect(reset.closest(".dangers")).toBe(dangers);
    for (const b of [clear, reset]) expect(b.classList.contains("danger")).toBe(true);
    expect(dangers.contains(document.querySelector('[role="status"]'))).toBe(false);
  });

  it("calls out the reset above what it removes", async () => {
    open();
    const row = (await screen.findByRole("button", { name: "Reset…" })).closest(".row")!;
    expect(row.querySelector(".warn")!.textContent).toBe(
      "Nuke everything; the factory reset button.",
    );
    expect(row.querySelector(".sub")!.textContent).toBe(
      "Removes everything this browser keeps, then signs out.",
    );
  });

  it("needs a connection to clear cached data, but not to reset", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    open();
    const clear = (await screen.findByRole("button", {
      name: "Clear cached data…",
    })) as HTMLButtonElement;
    expect(clear.disabled).toBe(true);
    expect(clear.closest(".row")!.textContent).toContain("Needs a connection to your server");
    expect((screen.getByRole("button", { name: "Reset…" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(clear.disabled).toBe(false));
  });

  it("resets by removing everything kept here and signing out", async () => {
    open();
    localStorage.setItem("rabbit-ears.volume", "0.5");
    sessionStorage.setItem("x", "y");
    await userEvent.click(await screen.findByRole("button", { name: "Reset…" }));
    const d = await screen.findByRole("dialog", { name: "Reset this browser?" });
    expect(d.textContent).toContain("signs out");
    await userEvent.click(within(d).getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(calls.map((c) => c.key)).toContain("POST /auth/sign-out"));
    await waitFor(() => expect(tokens.get()).toBeUndefined());
    expect(Object.keys(localStorage)).toEqual([]);
    expect(sessionStorage.length).toBe(0);
  });
});
