import { describe, expect, it, vi } from "vitest";
import { createApi } from "@rabbit-ears/core";
import { calls, json, mockFetch, until } from "@rabbit-ears/core/test-support";
import { uid } from "@rabbit-ears/core/uid";
import type { Handover } from "../remote-output";
import { airPlay } from "./airplay";

const display = { width: 2560, height: 1600, refreshRate: 60, hdrFormats: [] };

describe("the AirPlay output", () => {
  it("tells the session of each route change and reloads the stream a restart answers", async () => {
    const moved = { sessionId: uid(7), streamKey: "k2", positionMs: 30_000 };
    const api = createApi({
      baseUrl: "http://x/api/v2",
      fetch: mockFetch({
        [`PUT /playback/sessions/${uid(7)}/display`]: () =>
          json({ action: "restart", stream: moved }),
      }),
    });
    const video = document.createElement("video") as HTMLVideoElement & {
      webkitCurrentPlaybackTargetIsWireless?: boolean;
    };
    const hooks = {
      available: vi.fn(),
      connected: vi.fn(),
      changed: vi.fn(),
      stream: vi.fn(),
      ended: vi.fn(),
      reload: vi.fn(),
    };
    const handover = () => ({ api, sessionId: uid(7), display }) as unknown as Handover;
    const attached = airPlay.attach(video, handover, hooks);

    video.dispatchEvent(
      Object.assign(new Event("webkitplaybacktargetavailabilitychanged"), {
        availability: "available",
      }),
    );
    expect(hooks.available).toHaveBeenCalledWith(true);

    video.webkitCurrentPlaybackTargetIsWireless = true;
    expect(airPlay.display!(display, video)).toEqual({ ...display, target: "airplay" });
    video.dispatchEvent(new Event("webkitcurrentplaybacktargetiswirelesschanged"));
    await until(() => hooks.reload.mock.calls.length);
    expect(calls.find((c) => c.key === `PUT /playback/sessions/${uid(7)}/display`)?.body).toEqual({
      ...display,
      target: "airplay",
    });
    expect(hooks.reload).toHaveBeenCalledWith(moved, 30_000);
    expect(hooks.connected).not.toHaveBeenCalled();
    attached.dispose();
  });
});
