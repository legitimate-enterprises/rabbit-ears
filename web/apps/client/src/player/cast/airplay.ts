// The AirPlay output (Safari): the page's own video routes to a receiver, which fetches the stream
// itself, so the controls keep driving the local video. The session learns of each route change,
// which makes the stream carry subtitles the receiver draws.
import { ok } from "@rabbit-ears/core";
import type { RemoteOutput } from "../remote-output";
import { watchAirPlay, withAirPlay } from "./sender";

export const airPlay: RemoteOutput = {
  label: "AirPlay",
  icon: "airplay",
  display: withAirPlay,
  attach: (video, handover, hooks) =>
    watchAirPlay(video, {
      available: hooks.available,
      display: () => handover().display,
      sessionId: () => handover().sessionId,
      updateDisplay: (sessionId, display) =>
        ok(
          handover().api.PUT("/playback/sessions/{sessionId}/display", {
            params: { path: { sessionId } },
            body: display,
          }),
        ),
      reload: hooks.reload,
    }),
};
