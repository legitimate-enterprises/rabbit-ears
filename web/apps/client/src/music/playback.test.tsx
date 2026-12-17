// Music playback: the engine, the mini player under every page, and Now playing.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, renderApp, until } from "../test-support";
import { mockFetch } from "@rabbit-ears/core/test-support";
import { browserApi } from "@rabbit-ears/web-ui";
import { music, musicFor, resetMusic } from "./engine";
import {
  base,
  json,
  none,
  page,
  resetSessions,
  SONGS,
  stream,
  stubBrowser,
  ts,
} from "./test-fixtures";

vi.mock("hls.js", () => ({ default: class {} }));

const favs = `/profiles/${uid(1)}/favorites`;
const routes = (extra = {}, active = 1) => ({
  ...base(active),
  [`GET ${favs}`]: (_: unknown, u: URL) =>
    page(
      u.searchParams.get("kind") === "album"
        ? [{ itemId: uid(100), kind: "album", createdAt: ts }]
        : [],
    ),
  [`PUT ${favs}/${uid(2)}`]: none,
  ...extra,
});

beforeEach(async () => {
  resetMusic();
  await new Promise((r) => setTimeout(r, 0));
  calls.length = 0;
  resetSessions();
  localStorage.clear();
  stubBrowser();
});

const mini = () => screen.queryByRole("region", { name: "Music player" });
const albumPage = async (extra = {}) => {
  renderApp(`/album/${uid(100)}`, routes(extra));
  await waitFor(() => expect(document.querySelectorAll(".tracks .tr")).toHaveLength(4));
  return userEvent.setup();
};
const play = async (u: ReturnType<typeof userEvent.setup>) => {
  await u.click(within(screen.getByRole("main")).getByRole("button", { name: "Play" }));
  await until(() => music()?.pb);
};
const startedSessions = () => calls.filter((c) => c.key === "POST /playback/sessions");
const ended = (n: number) => calls.find((c) => c.key === `DELETE /playback/sessions/${uid(n)}`);
const withTime = (seconds: number) =>
  Object.defineProperty(music()!.audio, "currentTime", { configurable: true, value: seconds });
const up = () =>
  [...document.querySelectorAll("section[aria-label='Next up'] .tr b")].map((b) => b.textContent);

describe("the music engine, mini player and Now playing", () => {
  it("plays an album from a track; the mini player and Now playing follow it", async () => {
    const u = await albumPage();
    await u.click(document.querySelectorAll<HTMLElement>(".tracks .tr")[1]);
    await until(() => music()?.pb);
    expect(startedSessions()[0].body).toMatchObject({
      itemId: uid(2),
      positionMs: 0,
      profileId: uid(1),
    });
    expect(music()!.audio.getAttribute("src")).toBe(`${location.origin}/api/v2/streams/k1/0/file`);
    await waitFor(() => expect(mini()).toBeTruthy());
    expect(within(mini()!).getByText("Bodysnatchers")).toBeTruthy();
    expect(mini()!.querySelector(".sub")!.textContent).toBe("Radiohead · In Rainbows");
    expect(document.querySelector("li[aria-current=true] b")!.textContent).toBe("Bodysnatchers");

    await u.click(screen.getByTitle("Now playing"));
    await waitFor(() => expect(document.querySelector(".np-page .np-info")).toBeTruthy());
    expect(mini()).toBeTruthy();
    expect(document.querySelector(".back")!.getAttribute("href")).toBe(`/album/${uid(100)}`);
    // Title, artist and album each have their own slot; the stream is not narrated.
    const slots = [...document.querySelectorAll(".np-text > *")];
    expect(slots.map((e) => e.textContent)).toEqual(["Bodysnatchers", "Radiohead", "In Rainbows"]);
    expect(slots[1].getAttribute("href")).toBe(`/artist/${uid(50)}`);
    expect(slots[2].getAttribute("href")).toBe(`/album/${uid(100)}`);
    expect(document.querySelector(".np-page")!.textContent).not.toContain("Direct play");
    expect(up()).toEqual(["NudeRadiohead", "ReckonerRadiohead"]);
    expect(document.querySelector(".qhead .sub")!.textContent).toBe(
      "Playing from In Rainbows · 2 songs · 8m",
    );
    expect(document.querySelector(".qhead + ol + p")!.textContent).toBe(
      "Drag a song to reorder. The queue ends after Reckoner.",
    );
    fireEvent.keyDown(document.querySelector(".qrow .tr")!, { key: "ArrowDown", altKey: true });
    await waitFor(() => expect(up()).toEqual(["ReckonerRadiohead", "NudeRadiohead"]));
    await waitFor(() => expect(document.activeElement!.textContent).toContain("Nude"));
    await u.click(screen.getByRole("button", { name: "Remove Reckoner" }));
    expect(up()).toEqual(["NudeRadiohead"]);
    await u.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByRole("region", { name: "Next up" }).textContent).toContain(
      "Nothing up next.",
    );
  });

  it("moves a song in Next up by drag, and jumps to one by clicking it", async () => {
    const u = await albumPage();
    await play(u);
    await u.click(screen.getByTitle("Now playing"));
    await waitFor(() => expect(up()).toHaveLength(3));
    const rows = () => [
      ...document.querySelectorAll<HTMLElement>("section[aria-label='Next up'] .qrow"),
    ];
    fireEvent.dragStart(rows()[0]);
    fireEvent.drop(rows()[2]);
    await waitFor(() =>
      expect(up()).toEqual(["NudeRadiohead", "ReckonerRadiohead", "BodysnatchersRadiohead"]),
    );
    await u.click(rows()[1].querySelector(".tr")!);
    await waitFor(() => expect(music()!.q.current!.title).toBe("Reckoner"));
    expect(up()).toEqual(["BodysnatchersRadiohead"]);
  });

  it("stars the song playing on Now playing, and Shuffle and Repeat press only themselves", async () => {
    const u = await albumPage();
    await u.click(document.querySelectorAll<HTMLElement>(".tracks .tr")[1]);
    await until(() => music()?.pb);
    await u.click(screen.getByTitle("Now playing"));
    const star = () => document.querySelector<HTMLButtonElement>(".np-page button.star")!;
    await waitFor(() => expect(star() && !star().disabled).toBe(true));
    expect(star().getAttribute("aria-pressed")).toBe("false");
    await u.click(star());
    await waitFor(() => expect(star().getAttribute("aria-pressed")).toBe("true"));
    expect(calls.some((c) => c.key === `PUT ${favs}/${uid(2)}`)).toBe(true);
    const named = (l: string) => document.querySelector<HTMLElement>(`.actions [aria-label=${l}]`)!;
    for (const l of ["Shuffle", "Repeat"]) {
      expect(named(l).textContent).toBe("");
      expect(named(l).title).toBe(l);
      expect(named(l).getAttribute("aria-pressed")).toBe("false");
    }
    await u.click(named("Repeat"));
    expect(named("Repeat").getAttribute("aria-pressed")).toBe("true");
    expect(music()!.q.repeat).toBe(true);
    expect(named("Shuffle").getAttribute("aria-pressed")).toBe("false");
    await u.click(named("Shuffle"));
    expect(music()!.q.shuffle).toBe(true);
    expect(named("Repeat").getAttribute("aria-pressed")).toBe("true");
    expect(star().getAttribute("aria-pressed")).toBe("true");
  });

  it("flips the art to the file details and back, and forgets the choice on leaving", async () => {
    const u = await albumPage();
    await play(u);
    await u.click(screen.getByTitle("Now playing"));
    const info = await screen.findByRole("button", { name: "File details" });
    expect(document.querySelector(".np-details")).toBeNull();
    expect(document.querySelector(".np-art .art")).toBeTruthy();
    expect(info.getAttribute("aria-pressed")).toBe("false");

    await u.click(info);
    expect(document.querySelector(".np-art .art")).toBeNull();
    expect(info.getAttribute("aria-pressed")).toBe("true");
    const panel = document.querySelector<HTMLElement>(".np-details")!;
    expect([...panel.querySelectorAll("h2")].map((e) => e.textContent)).toEqual([
      "Source",
      "Delivered",
    ]);
    expect([...panel.querySelectorAll("dt")].map((e) => e.textContent)).toEqual([
      "Format",
      "Bitrate",
      "Sample rate",
      "Channels",
      "Size",
      "Playback",
      "Codec",
    ]);
    expect([...panel.querySelectorAll("dd")].map((e) => e.textContent)).toEqual([
      "LosslessFLAC",
      "900 kb/s",
      "44.1 kHz",
      "Stereo",
      "27.0 MB",
      "Direct play",
      "FLAC",
    ]);
    expect(panel.querySelector(".ok")!.textContent).toBe("Direct play");

    // The details are a target too.
    await u.click(panel);
    expect(document.querySelector(".np-details")).toBeNull();
    expect(document.querySelector(".np-art .art")).toBeTruthy();

    await u.click(info);
    await u.click(document.querySelector<HTMLElement>(".back")!);
    await waitFor(() => expect(document.querySelectorAll(".tracks .tr")).toHaveLength(4));
    await u.click(screen.getByTitle("Now playing"));
    await screen.findByRole("button", { name: "File details" });
    expect(document.querySelector(".np-details")).toBeNull();
  });

  it("offers no details when the stream carries none", async () => {
    const u = await albumPage({
      "POST /playback/sessions": () => ({ ...stream(), audio: undefined }),
    });
    await play(u);
    await u.click(screen.getByTitle("Now playing"));
    await waitFor(() => expect(document.querySelector(".np-text")).toBeTruthy());
    expect(document.querySelector(".np-art .art")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "File details" })).toBeNull();
  });

  it.each(["https://evil.com/api/v2/streams/k1/0/file", "//evil.com/s", "@evil.com/s"])(
    "plays nothing from a stream at %s and says it cannot play",
    async (streamUrl) => {
      const u = await albumPage({
        "POST /playback/sessions": () => ({ ...stream(), streamUrl }),
      });
      await play(u);
      await until(() => music()!.error);
      expect(music()!.error).toBe("No way to play this on this device.");
      expect(music()!.audio.getAttribute("src")).toBeNull();
    },
  );

  it("ends a finished song's session at its end and starts the next one", async () => {
    const u = await albumPage();
    await play(u);
    withTime(240);
    music()!.audio.dispatchEvent(new Event("ended"));
    await until(() => startedSessions().length === 2);
    expect(ended(1)!.query).toBe("?positionMs=240000");
    expect((startedSessions()[1].body as { itemId: string }).itemId).toBe(uid(2));
  });

  it("starts a song again at its position when the server has ended its session", async () => {
    const u = await albumPage({
      [`POST /playback/sessions/${uid(1)}/events`]: () =>
        json({ code: "not_found", message: "gone" }, 404),
    });
    await play(u);
    withTime(42);
    music()!.audio.dispatchEvent(new Event("error"));
    await until(
      () => music()!.audio.getAttribute("src") === `${location.origin}/api/v2/streams/k2/0/file`,
    );
    expect(startedSessions()[1].body).toMatchObject({ itemId: uid(1), positionMs: 42_000 });
    expect(mini()!.querySelector(".sub")!.textContent).toBe("Radiohead · In Rainbows");
  });

  it("reports once on pause, then not on the timer until it plays again", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const u = await albumPage();
      await play(u);
      const a = music()!.audio;
      let paused = false;
      Object.defineProperty(a, "paused", { configurable: true, get: () => paused });
      const reports = () =>
        calls.filter((c) => c.key === `PUT /playback/sessions/${uid(1)}/position`);
      const tick = async (ms: number) => {
        act(() => void vi.advanceTimersByTime(ms));
        await new Promise((r) => setTimeout(r, 20));
      };
      await tick(10_000);
      expect(reports().map((c) => c.body)).toMatchObject([{ paused: false }]);
      paused = true;
      act(() => void a.dispatchEvent(new Event("pause")));
      await tick(60_000);
      expect(reports().map((c) => (c.body as { paused: boolean }).paused)).toEqual([false, true]);
      paused = false;
      await tick(10_000);
      expect(reports()).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports before playing on after a long pause, and starts an ended song again there", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      let gone = false;
      const u = await albumPage({
        [`PUT /playback/sessions/${uid(1)}/position`]: () =>
          gone ? json({ code: "not_found", message: "gone" }, 404) : none(),
      });
      await play(u);
      const a = music()!.audio;
      let paused = false;
      Object.defineProperty(a, "paused", { configurable: true, get: () => paused });
      withTime(42);
      const asked = () =>
        calls
          .filter((c) => c.key.endsWith("/position") || c.key === "POST /playback/sessions")
          .map((c) => [c.key, c.body]);
      const pauseFor = async (ms: number) => {
        paused = true;
        act(() => void a.dispatchEvent(new Event("pause")));
        vi.setSystemTime(Date.now() + ms);
        paused = false;
        act(() => void a.dispatchEvent(new Event("play")));
        await new Promise((r) => setTimeout(r, 20));
      };
      await pauseFor(60_000);
      gone = true;
      await pauseFor(31 * 60_000);
      await until(() => a.getAttribute("src") === `${location.origin}/api/v2/streams/k2/0/file`);
      const at = { positionMs: 42_000 };
      expect(asked()).toEqual([
        ["POST /playback/sessions", expect.anything()],
        [`PUT /playback/sessions/${uid(1)}/position`, { ...at, paused: true }],
        [`PUT /playback/sessions/${uid(1)}/position`, { ...at, paused: true }],
        [`PUT /playback/sessions/${uid(1)}/position`, { ...at, paused: false }],
        ["POST /playback/sessions", expect.objectContaining({ itemId: uid(1), ...at })],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends the song's session at its position when the page goes away", async () => {
    const u = await albumPage();
    await play(u);
    withTime(42);
    window.dispatchEvent(new Event("pagehide"));
    await until(() => ended(1));
    expect(ended(1)!.query).toBe("?positionMs=42000");
  });

  it("Stop ends the song, empties the queue and hides the mini player", async () => {
    const u = await albumPage();
    await play(u);
    await waitFor(() => expect(mini()).toBeTruthy());
    expect(
      [...mini()!.querySelectorAll(".mctl button")].map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Previous", "Play", "Next", "Stop"]);
    await u.click(within(mini()!).getByRole("button", { name: "Stop" }));
    await until(() => ended(1));
    expect(mini()).toBeNull();
    expect(music()!.q.current).toBeUndefined();
    expect(music()!.audio.getAttribute("src")).toBeNull();
  });

  it("hides the mini player when the last song ends", async () => {
    const u = await albumPage();
    await u.click(document.querySelectorAll<HTMLElement>(".tracks .tr")[3]);
    await until(() => music()?.pb);
    await waitFor(() => expect(mini()).toBeTruthy());
    music()!.audio.dispatchEvent(new Event("ended"));
    await waitFor(() => expect(mini()).toBeNull());
  });

  it("seeks, mutes and sets the volume from the mini player, and remembers the volume", async () => {
    const u = await albumPage();
    await play(u);
    await waitFor(() => expect(mini()).toBeTruthy());
    fireEvent.change(within(mini()!).getByLabelText("Volume"), { target: { value: "0.4" } });
    expect(music()!.audio.volume).toBe(0.4);
    await until(() => localStorage.getItem("rabbit-ears.volume") === "0.4");
    await u.click(within(mini()!).getByRole("button", { name: "Mute" }));
    expect(music()!.audio.muted).toBe(true);
    await u.click(within(mini()!).getByRole("button", { name: "Unmute" }));
    expect(music()!.audio.muted).toBe(false);
    music()!.audio.dispatchEvent(new Event("loadedmetadata"));
    Object.defineProperty(music()!.audio, "duration", { configurable: true, value: 240 });
    fireEvent.change(within(mini()!).getByLabelText("Seek"), { target: { value: "60" } });
    expect(music()!.audio.currentTime).toBe(60);
    // A new engine starts at the volume this device chose.
    act(() => resetMusic());
    await u.click(document.querySelectorAll<HTMLElement>(".tracks .tr")[0]);
    await until(() => music()?.pb);
    expect(music()!.audio.volume).toBe(0.4);
  });

  it("pauses music for the video player and keeps the mini player off it", async () => {
    const u = await albumPage();
    await play(u);
    await waitFor(() => expect(mini()).toBeTruthy());
    const paused = vi.spyOn(music()!.audio, "pause");
    act(() => {
      history.pushState(null, "", `/play/${uid(30)}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitFor(() => expect(paused).toHaveBeenCalled());
    expect(mini()).toBeNull();
  });

  it("empties the queue when another profile takes the device", async () => {
    const u = await albumPage();
    await play(u);
    await waitFor(() => expect(mini()).toBeTruthy());
    const engine = music()!;
    act(() => resetMusic());
    await waitFor(() => expect(mini()).toBeNull());
    expect(music()).toBeUndefined();
    await until(() => ended(1));
    expect(engine.q.current).toBeDefined();
  });

  it("says nothing is playing, with a way to Music, when it is not", async () => {
    renderApp("/now-playing", routes());
    expect(await screen.findByText("Nothing is playing.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Music" }).getAttribute("href")).toBe("/music");
  });

  it("leaves Now playing for Music when Stop empties the queue", async () => {
    const u = await albumPage();
    await play(u);
    await u.click(screen.getByTitle("Now playing"));
    await screen.findByRole("region", { name: "Now playing" });
    await u.click(within(mini()!).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(location.pathname).toBe("/music"));
  });

  it("plays a music station live, with only Stop, and the server's order after it", async () => {
    const songs = SONGS;
    const program = (s: (typeof SONGS)[number], ms: number) => ({
      kind: "song",
      itemId: s.id,
      editionId: s.id,
      startsAt: ts,
      endsAt: new Date(Date.now() + ms).toISOString(),
      durationMs: 200_000,
      song: s,
    });
    const onAir = {
      status: "on_air",
      now: program(songs[0], 3_600_000),
      upNext: [program(songs[2], 7_200_000)],
    };
    const station = { id: uid(30), name: "Kitchen Radio", kind: "music", onAir };
    const r = routes({
      [`POST /stations/${uid(30)}/playback`]: () => ({ stream: stream(), onAir }),
    });
    renderApp("/music", r);
    await screen.findByRole("link", { name: /Blue Train/ });
    const m = musicFor(browserApi(mockFetch(r)), uid(1));
    await act(async () => void (await m.tune(station as never)));
    await waitFor(() => expect(mini()).toBeTruthy());
    expect(
      [...mini()!.querySelectorAll(".mctl button")].map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Stop"]);
    expect(mini()!.querySelector(".sub")!.textContent).toBe("Radiohead · Kitchen Radio");
    expect(mini()!.querySelector("input[aria-label=Seek]")).toBeNull();

    const u = userEvent.setup();
    await u.click(screen.getByTitle("Now playing"));
    await screen.findByRole("region", { name: "Next up" });
    expect(document.querySelector(".back")!.getAttribute("href")).toBe("/music?view=stations");
    expect(up()).toEqual(["NudeRadiohead"]);
    expect(screen.getByText(/The station sets the order/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
    await u.click(
      within(document.querySelector(".np-page") as HTMLElement).getByRole("button", {
        name: "Stop",
      }),
    );
    await waitFor(() => expect(mini()).toBeNull());
    expect(location.pathname).toBe("/music");
  });
});
