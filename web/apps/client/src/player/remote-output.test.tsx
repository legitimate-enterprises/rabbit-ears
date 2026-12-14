import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, health, item, json, none, page, renderApp, shell, until } from "../test-support";
import { chromecast } from "./cast/chromecast";
import {
  localOutput,
  remoteOutputs,
  type Handover,
  type Output,
  type RemoteHooks,
} from "./remote-output";

vi.mock("hls.js", () => ({ default: class {} }));

const stream = {
  sessionId: uid(7),
  entry: {
    position: 0,
    verdict: "direct_play",
    videoAction: "copy",
    audioAction: "copy",
    subtitleAction: "none",
    bad: false,
  },
  streamUrl: "/api/v2/streams/k/0/file",
  streamKind: "file",
  positionMs: 0,
  negotiated: { verdict: "direct_play" },
  rungs: [],
  sidecars: [],
};

beforeEach(async () => {
  await new Promise((r) => setTimeout(r, 10));
  calls.length = 0;
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  HTMLMediaElement.prototype.play = async () => {};
  HTMLMediaElement.prototype.pause = () => {};
  Object.defineProperty(navigator, "mediaCapabilities", {
    configurable: true,
    value: { decodingInfo: async () => ({ supported: false }) },
  });
});
afterEach(() => void remoteOutputs.splice(0));

describe("local output", () => {
  it("drives the video element and reads its state back", async () => {
    const video = document.createElement("video");
    let now = 0;
    Object.defineProperty(video, "currentTime", { get: () => now, set: (v) => (now = v) });
    const apply = vi.fn(async () => {});
    const out = localOutput(video, apply);
    out.seek(42_500);
    out.setVolume(0.4);
    out.setMuted(true);
    expect(out.state()).toMatchObject({ positionMs: 42_500, volume: 0.4, muted: true });
    out.syncSeek(10_000);
    expect(now).toBe(10);
    const track = (id: string, forced: boolean) => {
      const t = document.createElement("track");
      t.dataset.id = id;
      t.dataset.forced = String(forced);
      Object.defineProperty(t, "track", { value: { mode: "disabled" } });
      video.append(t);
      return t.track;
    };
    const [full, forced] = [track("a", false), track("b", true)];
    out.textTrack(undefined, false);
    expect([full.mode, forced.mode]).toEqual(["hidden", "showing"]);
    out.textTrack("a", false);
    expect([full.mode, forced.mode]).toEqual(["showing", "hidden"]);
    out.textTrack("a", true);
    expect([full.mode, forced.mode]).toEqual(["hidden", "hidden"]);
    const u = { action: "continue", stream } as never;
    await out.apply(u);
    expect(apply).toHaveBeenCalledWith(u);
  });
});

describe("a remote output", () => {
  it("gets a button while available, the handover on pick, and the controls once connected", async () => {
    let hooks!: RemoteHooks;
    let handover!: () => Handover;
    const pick = vi.fn();
    const dispose = vi.fn();
    remoteOutputs.push({
      label: "Cast",
      icon: "cast",
      attach: (_video, h, k) => ((handover = h), (hooks = k), { pick, dispose }),
    });
    renderApp(
      `/play/${uid(5)}`,
      shell({
        [`GET /items/${uid(5)}`]: item(5, "movie"),
        "GET /media-files": page([]),
        "GET /watch-together": page([]),
        "GET /playback/sessions": page([]),
        "POST /playback/sessions": () => json(stream, 201),
        [`PUT /playback/sessions/${uid(7)}/position`]: none,
        [`DELETE /playback/sessions/${uid(7)}`]: none,
        [`PUT /playback/sessions/${uid(8)}/position`]: none,
        [`PUT /playback/sessions/${uid(8)}/tracks`]: () => json({ action: "continue", stream }),
      }),
    );
    await until(() => hooks);
    expect(screen.queryByRole("button", { name: "Cast" })).toBeNull();
    act(() => hooks.available(true));
    act(() => screen.getByRole("button", { name: "Cast" }).click());
    expect(pick).toHaveBeenCalledOnce();
    expect(handover()).toMatchObject({
      title: "T5",
      sessionId: uid(7),
      start: { kind: "item", profileId: uid(1), itemId: uid(5), positionMs: 0 },
      network: { auto: true },
    });

    // Connected, it ends the local session and the controls drive it.
    await act(() => handover().endLocal());
    expect(calls.filter((c) => c.key === `DELETE /playback/sessions/${uid(7)}`).length).toBe(1);
    const state = { paused: true, positionMs: 30_000, durationMs: 60_000, volume: 1, muted: false };
    const remote: Output = {
      state: () => state,
      play: vi.fn(() => void (state.paused = false)),
      pause: vi.fn(),
      seek: vi.fn(),
      setVolume: vi.fn(),
      setMuted: vi.fn(),
      textTrack: vi.fn(),
      apply: vi.fn(async () => {}),
      syncSeek: vi.fn(),
      stop: vi.fn(),
    };
    act(() => hooks.connected(remote));
    await until(() => document.querySelector(".tm")?.textContent === "0:30");
    act(() => screen.getByRole("button", { name: "Play" }).click());
    expect(remote.play).toHaveBeenCalled();
    act(() => hooks.changed());
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    act(() => screen.getByRole("button", { name: "Forward 10 seconds" }).click());
    expect(remote.seek).toHaveBeenCalledWith(40_000);

    // A pick while casting goes to the cast session, at the receiver's position.
    const cast = { ...stream, sessionId: uid(8) };
    act(() => hooks.stream(cast as never));
    act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "c" })));
    await until(() => (remote.apply as Mock).mock.calls.length);
    expect(calls.find((c) => c.key === `PUT /playback/sessions/${uid(8)}/position`)?.body).toEqual({
      positionMs: 30_000,
      paused: false,
    });
    expect(calls.some((c) => c.key === `PUT /playback/sessions/${uid(7)}/tracks`)).toBe(false);
    // The receiver shows the pick once the answer has played.
    await until(() => (remote.textTrack as Mock).mock.calls.length === 2);
    expect((remote.textTrack as Mock).mock.lastCall).toEqual([undefined, true]);
  });
});

describe("the Cast button", () => {
  it("asks nothing of Google until it is pressed", async () => {
    remoteOutputs.push(chromecast());
    const gstatic = () => document.querySelectorAll("script[src*='gstatic.com']").length;
    renderApp(
      `/play/${uid(5)}`,
      shell({
        "GET /health": { ...health, publicUrl: "https://media.example.com" },
        [`GET /items/${uid(5)}`]: item(5, "movie"),
        "GET /media-files": page([]),
        "GET /watch-together": page([]),
        "GET /playback/sessions": page([]),
        "POST /playback/sessions": () => json(stream, 201),
        [`PUT /playback/sessions/${uid(7)}/position`]: none,
        [`DELETE /playback/sessions/${uid(7)}`]: none,
      }),
    );
    await until(() => screen.queryByRole("button", { name: "Cast" }));
    expect(gstatic()).toBe(0);
    act(() => screen.getByRole("button", { name: "Cast" }).click());
    expect(gstatic()).toBe(1);
  });
});
