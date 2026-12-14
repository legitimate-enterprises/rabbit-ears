// Tuning in to a station, with fakes in place of the live session, the player and the music engine.
import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@rabbit-ears/core";
import { tuneIn, type OnAir } from "@rabbit-ears/core/stations";
import { uid } from "@rabbit-ears/core/uid";
import type { Playback } from "../player/playback";
import { later, onNow, program, songProgram, station } from "../stations/test-fixtures";
import { calls, json, renderApp, shell } from "../test-support";

const fake = vi.hoisted(() => ({
  start: undefined as unknown as () => Promise<unknown>,
  tune: (() => {}) as (s: unknown) => void,
}));
vi.mock("../player/playback", async (real) => ({
  ...(await real<typeof import("../player/playback")>()),
  tuneStation: (api: Parameters<typeof tuneIn>[0], stationId: string) =>
    tuneIn(api, stationId, () => fake.start() as Promise<Playback>),
}));
vi.mock("../player/player", async (real) => ({
  ...(await real<typeof import("../player/player")>()),
  Player: ({ p }: { p: { live: { station: { name: string } } } }) => (
    <p>playing {p.live.station.name}</p>
  ),
}));
vi.mock("../music/engine", async (real) => ({
  ...(await real<typeof import("../music/engine")>()),
  musicFor: () => ({ tune: (s: unknown) => fake.tune(s) }),
}));

const live = (end = vi.fn(async () => {})) => ({ onAir: onNow() as OnAir, end });

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  fake.start = vi.fn(async () => live());
});

const routes = (s = station(4, "The Big Screen"), extra: Record<string, unknown> = {}) =>
  shell({ [`GET /stations/${uid(4)}`]: s, ...extra });

describe("Tune", () => {
  it("plays a video station's live stream in the player", async () => {
    renderApp(`/tune/${uid(4)}`, routes());
    expect(await screen.findByText("playing The Big Screen")).toBeTruthy();
    expect(fake.start).toHaveBeenCalledOnce();
  });

  it("ends a session it started if the page was left meanwhile", async () => {
    const end = vi.fn(async () => {});
    let release!: (s: unknown) => void;
    fake.start = () => new Promise((r) => (release = r));
    const view = renderApp(`/tune/${uid(4)}`, routes());
    await waitFor(() => expect(release).toBeTypeOf("function"));
    view.unmount();
    release(live(end));
    await waitFor(() => expect(end).toHaveBeenCalledOnce());
  });

  it("tunes a music station in the engine and moves to Now playing", async () => {
    const tuned = vi.fn();
    fake.tune = tuned;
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
    fake.start = vi.fn(async () => {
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
      /^Next up at .+: Moon Pie$/,
    );
    expect(await screen.findByText("playing The Big Screen", {}, { timeout: 4000 })).toBeTruthy();
    expect(fake.start).toHaveBeenCalledTimes(2);
  });

  it("says when the station is off its schedule", async () => {
    fake.start = async () => {
      throw new ApiError("off air", 409, [], "off_air");
    };
    renderApp(
      `/tune/${uid(4)}`,
      routes(station(4, "The Big Screen", { onAir: { status: "off_schedule", upNext: [] } })),
    );
    expect(await screen.findByText("Nothing scheduled")).toBeTruthy();
  });

  it("says why it cannot play, and offers Home", async () => {
    fake.start = async () => {
      throw new ApiError("no", 409, [], "unplayable");
    };
    renderApp(`/tune/${uid(4)}`, routes());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "No way to play this on this device.",
    );
    expect(screen.getByRole("link", { name: "Home" }).getAttribute("href")).toBe("/");
  });

  it("shows the server's error when the station cannot be read", async () => {
    renderApp(
      `/tune/${uid(4)}`,
      shell({ [`GET /stations/${uid(4)}`]: json({ code: "not_found", message: "gone" }, 404) }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe("gone");
  });
});
