// Tuning in to a station, with fake seams in place of the player and the music engine.
import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@rabbit-ears/core";
import type { OnAir } from "@rabbit-ears/core/stations";
import { uid } from "@rabbit-ears/core/uid";
import { seams, type LiveSession } from "../stations/seams";
import { later, onNow, program, songProgram, station } from "../stations/test-fixtures";
import { calls, json, renderApp, shell } from "../test-support";

const live = (end = vi.fn(async () => {})): LiveSession => ({ onAir: onNow() as OnAir, end });

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams];
  seams.LivePlayer = ({ station: s }) => <p>playing {s.name}</p>;
});

const routes = (s = station(4, "The Big Screen"), extra: Record<string, unknown> = {}) =>
  shell({ [`GET /stations/${uid(4)}`]: s, ...extra });

describe("Tune", () => {
  it("plays a video station's live stream in the player", async () => {
    seams.startLive = vi.fn(async () => live());
    renderApp(`/tune/${uid(4)}`, routes());
    expect(await screen.findByText("playing The Big Screen")).toBeTruthy();
    expect(seams.startLive).toHaveBeenCalledOnce();
  });

  it("ends a session it started if the page was left meanwhile", async () => {
    const end = vi.fn(async () => {});
    let release!: (s: LiveSession) => void;
    seams.startLive = () => new Promise((r) => (release = r));
    const view = renderApp(`/tune/${uid(4)}`, routes());
    await waitFor(() => expect(release).toBeTypeOf("function"));
    view.unmount();
    release(live(end));
    await waitFor(() => expect(end).toHaveBeenCalledOnce());
  });

  it("tunes a music station in the engine and moves to Now playing", async () => {
    const tuned = vi.fn();
    seams.tuneMusic = tuned;
    renderApp(
      `/tune/${uid(5)}`,
      shell({
        [`GET /stations/${uid(5)}`]: station(5, "Kitchen Radio", {
          kind: "music",
          onAir: onNow(songProgram(40, "Paper Lanterns", later(-1))),
        }),
      }),
    );
    await waitFor(() => expect(location.pathname).toBe("/now-playing"));
    expect(tuned).toHaveBeenCalledWith(expect.objectContaining({ id: uid(5) }));
  });

  it("shows the station's own screen between programs, and asks again when the next starts", async () => {
    const soon = new Date(Date.now() + 1500).toISOString();
    const next = program(32, "Moon Pie", soon);
    let tries = 0;
    seams.startLive = vi.fn(async () => {
      if (tries++ === 0) throw new ApiError("off air", 409, [], "off_air", undefined, soon);
      return live();
    });
    renderApp(
      `/tune/${uid(4)}`,
      routes(
        station(4, "The Big Screen", {
          onAir: { status: "between_programs", next, upNext: [next] },
        }),
      ),
    );
    expect(await screen.findByRole("heading", { level: 1, name: "The Big Screen" })).toBeTruthy();
    expect(document.querySelector(".player.offair .idbody p")!.textContent).toMatch(
      /^Up next at .+: Moon Pie$/,
    );
    expect(await screen.findByText("playing The Big Screen", {}, { timeout: 4000 })).toBeTruthy();
    expect(seams.startLive).toHaveBeenCalledTimes(2);
  });

  it("says when the station is off its schedule", async () => {
    seams.startLive = async () => {
      throw new ApiError("off air", 409, [], "off_air");
    };
    renderApp(
      `/tune/${uid(4)}`,
      routes(station(4, "The Big Screen", { onAir: { status: "off_schedule", upNext: [] } })),
    );
    expect(await screen.findByText("Nothing scheduled")).toBeTruthy();
  });

  it("says why it cannot play, and offers Home", async () => {
    seams.startLive = async () => {
      throw new ApiError("no", 409, [], "unplayable");
    };
    renderApp(`/tune/${uid(4)}`, routes());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "No way to play this on this device.",
    );
    expect(screen.getByRole("link", { name: "Home" }).getAttribute("href")).toBe("/");
  });

  it("says so when no player is wired in", async () => {
    delete seams.LivePlayer;
    renderApp(`/tune/${uid(4)}`, routes());
    expect((await screen.findByRole("alert")).textContent).toBe("Live playback is not available.");
  });

  it("shows the server's error when the station cannot be read", async () => {
    renderApp(
      `/tune/${uid(4)}`,
      shell({ [`GET /stations/${uid(4)}`]: json({ code: "not_found", message: "gone" }, 404) }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe("gone");
  });
});
