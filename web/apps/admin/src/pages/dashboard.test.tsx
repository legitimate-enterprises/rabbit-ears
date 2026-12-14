// The dashboard over a mocked API: now playing, the gauges, libraries, activity and running tasks.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, none, page, renderAdmin, shell, until, ts } from "../test-support";

const ada = {
  id: uid(1),
  kind: "adult",
  name: "Ada",
  isAdmin: true,
  createdAt: ts,
  modifiedAt: ts,
};
const device = { id: uid(9), name: "Admin web", platform: "web", accountId: uid(1), createdAt: ts };
const stats = {
  cpuPercent: 18.4,
  memoryUsedBytes: 3_100_000_000,
  memoryTotalBytes: 16_000_000_000,
  storageUsedBytes: 14_200_000_000_000,
  storageTotalBytes: 20_000_000_000_000,
  activeTranscodes: 1,
  maxTranscodes: 3,
};
const session = {
  id: uid(4),
  deviceId: uid(9),
  accountId: uid(1),
  itemId: uid(8),
  mediaFileId: uid(1),
  positionMs: 84_000,
  currentEntry: 0,
  plan: [{ position: 0, verdict: "video_transcode", bad: false }],
  videoEncoder: "hardware",
  transcodeReason: "HEVC Main10 is not decodable here",
};
const library = (id: number, name: string, kind: string, extra = {}) => ({
  id: uid(id),
  name,
  kind,
  scanHour: 3,
  watchFiles: false,
  folders: [],
  stats: {
    movies: 3,
    shows: 0,
    seasons: 0,
    episodes: 0,
    files: 3,
    bytes: 4_100_000_000,
    unmatched: 1,
  },
  createdAt: ts,
  modifiedAt: ts,
  ...extra,
});
const conversion = (id: number, mediaFileId: number, over: Record<string, unknown>) => ({
  id: uid(id),
  mediaFileId: uid(mediaFileId),
  status: "queued",
  verdict: "video_transcode",
  container: "mp4",
  height: 0,
  bitrate: 0,
  sizeBytes: 1,
  estimated: true,
  progress: 0,
  downloads: 1,
  createdAt: ts,
  ...over,
});
const file = (id: number, itemId: number) => ({
  id: uid(id),
  itemId: uid(itemId),
  path: "f",
  sizeBytes: 1,
  fileModifiedAt: "",
  tracks: [],
  chapters: [],
});
const scan = {
  id: uid(2),
  name: "Scan Movies",
  kind: `scan:${uid(1)}`,
  enabled: true,
  createdAt: "",
  lastRun: { id: uid(3), taskId: uid(2), status: "running", progress: 0.5, startedAt: ts },
};

let sessions: unknown[];
let tasks: unknown[];
let active: unknown[];
let libs: unknown[];
const open = (extra = {}) =>
  renderAdmin(
    "/dashboard",
    shell({
      "GET /stats": stats,
      "GET /libraries": () => page(libs),
      "GET /tasks": () => page(tasks),
      "GET /sessions": () => page(sessions),
      "GET /accounts": page([ada]),
      "GET /devices": page([device]),
      "GET /conversions": (_: unknown, url: URL) =>
        url.searchParams.get("active") === "true" ? page(active) : page([]),
      [`GET /media-files/${uid(11)}`]: file(11, 8),
      [`GET /media-files/${uid(12)}`]: file(12, 20),
      [`GET /media-files/${uid(13)}`]: file(13, 30),
      [`GET /items/${uid(8)}`]: { id: uid(8), kind: "movie", parsedTitle: "Heat" },
      [`GET /items/${uid(20)}`]: {
        id: uid(20),
        kind: "episode",
        parsedTitle: "Show",
        metadata: { title: "Pilot" },
      },
      [`GET /music/songs/${uid(30)}`]: { id: uid(30), title: "Blue Monday" },
      ...extra,
    }),
  );

const region = (name: string) => screen.findByRole("region", { name });
const running = () => document.querySelector("[aria-label='Running tasks']");
const bars = () =>
  [...(running()?.querySelectorAll(".card > div") ?? [])].map((r) => [
    r.firstElementChild?.textContent,
    r.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow"),
  ]);
const count = (key: string) => calls.filter((c) => c.key.startsWith(key)).length;
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  sessions = [session];
  tasks = [];
  active = [];
  libs = [];
});
afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
});

describe("dashboard", () => {
  it("opens the web client in a new tab, as its only action", async () => {
    open();
    await screen.findByRole("heading", { name: "Dashboard" });
    const actions = [...document.querySelectorAll<HTMLAnchorElement>(".head .actions > *")];
    expect(actions.map((a) => a.textContent)).toEqual(["Open web client"]);
    expect([actions[0].getAttribute("href"), actions[0].target, actions[0].rel]).toEqual([
      "/",
      "_blank",
      "noopener",
    ]);
    expect(actions[0].classList.contains("p")).toBe(true);
    expect(actions[0].querySelector("svg")).not.toBeNull();
  });

  it("shows four server gauges from the stats endpoint", async () => {
    open();
    const g = async (name: string) => (await region(name)).textContent;
    expect(await g("CPU")).toContain("18%");
    expect(await g("Memory")).toContain("3.1 of 16 GB");
    expect(await g("Storage")).toContain("14.2 of 20 TB");
    expect(await g("Storage")).toContain("5.8 TB free");
    expect(await g("Transcodes")).toContain("1 of 3");
    expect(
      within(await region("CPU"))
        .getByRole("progressbar")
        .getAttribute("aria-valuenow"),
    ).toBe("18");
  });

  it("refreshes the gauges on an interval only while the page is visible", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    open();
    await region("CPU");
    const before = count("GET /stats");
    await tick(5000);
    expect(count("GET /stats")).toBe(before + 1);
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await tick(10_000);
    expect(count("GET /stats")).toBe(before + 1);
  });

  it("lists each library's contents and requests a scan from its row, once", async () => {
    libs = [
      library(1, "Movies", "movies"),
      library(6, "Shows", "tv", {
        stats: {
          movies: 0,
          shows: 5,
          seasons: 5,
          episodes: 6,
          files: 6,
          bytes: 12_345_000_000,
          unmatched: 0,
        },
      }),
    ];
    tasks = [{ ...scan, lastRun: undefined }];
    let queued = 0;
    open({ [`POST /tasks/${uid(2)}/runs`]: () => (queued++, { id: uid(7) }) });
    const card = await region("Libraries");
    expect(card.textContent).toContain("3 movies · 4.1 GB · 1 unmatched");
    expect(card.textContent).toContain("5 shows · 5 seasons · 6 episodes · 12.3 GB");
    const [movies, shows] = within(card).getAllByRole("button", { name: "Scan" });
    // Shows has no scan task yet.
    expect((shows as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(movies);
    expect(await within(card).findByRole("button", { name: "Queued" })).toBeTruthy();
    expect(queued).toBe(1);
    expect(
      (within(card).getByRole("button", { name: "Queued" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("says what a scan did under Recent activity, newest first, eight at most", async () => {
    const run = (n: number, startedAt: string, summary?: string) => ({
      id: uid(n),
      taskId: uid(n),
      status: "succeeded",
      progress: 1,
      summary,
      startedAt,
    });
    tasks = Array.from({ length: 10 }, (_, i) => ({
      id: uid(20 + i),
      name: `Task ${i}`,
      kind: "x",
      enabled: true,
      createdAt: "",
      lastRun: run(
        20 + i,
        `2026-01-0${(i % 9) + 1}T00:00:00Z`,
        i === 8 ? "2 shows, 6 episodes added" : undefined,
      ),
    }));
    open();
    const card = await region("Recent activity");
    expect([...card.querySelectorAll(".card > div")]).toHaveLength(8);
    expect(card.textContent).toContain("2 shows, 6 episodes added");
    // Task 8 started 2026-01-09, the latest; Task 7 and Task 0..., a tie, keep their order.
    expect(card.querySelector(".card > div")!.textContent).toContain("Task 8");
  });

  it("says there is no activity or no libraries yet", async () => {
    open();
    expect((await region("Libraries")).textContent).toContain("No libraries yet.");
    expect((await region("Recent activity")).textContent).toContain("No activity yet.");
  });
});

describe("now playing", () => {
  it("shows the verdict, position, encoder and reason", async () => {
    open();
    const row = within(await region("Now playing")).getAllByRole("row")[1];
    expect(row.querySelector(".tag.warn")?.textContent).toBe("Video transcode");
    expect(row.textContent).toContain("Hardware encoder");
    expect(row.textContent).toContain("HEVC Main10 is not decodable here");
    expect(row.textContent).toContain("1:24");
    expect(row.textContent).toContain("Heat");
    expect(row.textContent).toContain("Ada");
    expect(row.textContent).toContain("Admin web");
  });

  it("marks a direct play as fine, and says nothing playing", async () => {
    sessions = [
      {
        ...session,
        plan: [{ position: 0, verdict: "direct_play", bad: false }],
        videoEncoder: "none",
        transcodeReason: undefined,
      },
    ];
    open();
    expect((await screen.findByText("Direct play")).className).toBe("tag ok");
    sessions = [];
    open();
    expect((await screen.findAllByText("Nothing playing.")).length).toBeGreaterThan(0);
  });

  it("shows a position past the hour with its hours", async () => {
    sessions = [{ ...session, positionMs: 7_507_000 }];
    open();
    expect(within(await region("Now playing")).getAllByRole("row")[1].textContent).toContain(
      "2:05:07",
    );
  });

  it("names a song and a YouTube video, which /items does not find", async () => {
    sessions = [
      { ...session, id: uid(2), itemId: uid(12) },
      { ...session, id: uid(3), itemId: uid(13) },
    ];
    open({
      [`GET /music/songs/${uid(12)}`]: { id: uid(12), title: "Roygbiv" },
      [`GET /youtube/videos/${uid(13)}`]: { id: uid(13), title: "Lathe turning basics" },
    });
    const text = (await region("Now playing")).textContent;
    await until(() => document.body.textContent!.includes("Roygbiv"));
    expect((await region("Now playing")).textContent).toContain("Lathe turning basics");
    expect(text).not.toContain("Item ");
  });

  it("stops a session and reads the card again", async () => {
    let stopped = false;
    sessions = [session];
    open({
      [`DELETE /sessions/${uid(4)}`]: () => ((stopped = true), (sessions = []), none()),
    });
    const stop = await screen.findByRole("button", { name: "Stop" });
    expect(stop.title).toBe("Stop");
    expect(stop.textContent).toBe("");
    await userEvent.click(stop);
    await waitFor(() => expect(stopped).toBe(true));
    await until(() => !screen.queryByRole("button", { name: "Stop" }));
  });

  it("asks for a title, a file and the accounts and devices once, however many polls follow", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    active = [conversion(5, 11, { status: "converting", height: 720, progress: 0.25 })];
    open();
    await region("Now playing");
    await until(() => count("GET /conversions") > 0);
    const polled = count("GET /conversions");
    for (let i = 0; i < 2; i++) await tick(5000);
    expect(count("GET /conversions")).toBe(polled + 2);
    expect(bars()).toEqual([["Heat · Download · 720p", "25"]]);
    expect(count("GET /accounts")).toBe(1);
    expect(count("GET /devices")).toBe(1);
    expect(count(`GET /items/${uid(8)}`)).toBe(1);
    expect(count(`GET /media-files/${uid(11)}`)).toBe(1);
  });

  it("reads the accounts and devices again for an account it has not seen", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let accounts = [ada];
    open({ "GET /accounts": () => page(accounts) });
    await region("Now playing");
    await until(() => count("GET /accounts") === 1);
    accounts = [ada, { ...ada, id: uid(2), name: "Grace" }];
    sessions = [session, { ...session, id: uid(5), accountId: uid(2) }];
    await tick(5000);
    await until(() => screen.queryByText("Grace"));
    expect(count("GET /accounts")).toBe(2);
  });

  it("does not poll again while the last poll is still waiting", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let asked = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held = false;
    open({
      "GET /stats": async () => (asked++, held && (await gate), stats),
    });
    await region("CPU");
    const opened = asked;
    held = true;
    await tick(20_000);
    expect(asked).toBe(opened + 1);
    release();
    await tick(0);
    await tick(5000);
    expect(asked).toBe(opened + 2);
  });
});

describe("running tasks", () => {
  it("lists conversions for downloads beside running tasks, outside the transcode limit", async () => {
    tasks = [scan];
    active = [
      conversion(5, 11, { status: "converting", height: 720, codec: "h264", progress: 0.25 }),
      conversion(4, 12, { height: 1080, codec: "h264" }),
    ];
    open();
    await until(() => bars().length === 3);
    expect(bars()).toEqual([
      ["Scan Movies", "50"],
      ["Heat · Download · 720p", "25"],
      ["Pilot · Download · 1080p · Queued", "0"],
    ]);
    expect((await region("Transcodes")).textContent).toContain("1 of 3");
  });

  it("fills a bar to 100% only once its work is done", async () => {
    tasks = [{ ...scan, lastRun: { ...scan.lastRun, progress: 0.996 } }];
    open();
    await until(() => bars().length === 1);
    expect(bars()).toEqual([["Scan Movies", "99"]]);
    expect((await region("Running tasks")).querySelector<HTMLElement>(".bar i")?.style.width).toBe(
      "99%",
    );
  });

  it("says the time a task or conversion has left", async () => {
    tasks = [{ ...scan, lastRun: { ...scan.lastRun, secondsLeft: 380 } }];
    active = [
      conversion(5, 11, { status: "converting", height: 720, progress: 0.25, secondsLeft: 30 }),
    ];
    open();
    await until(() => bars().length === 2);
    expect(bars()).toEqual([
      ["Scan Movies · about 6 min left", "50"],
      ["Heat · Download · 720p · less than a minute left", "25"],
    ]);
  });

  it("names a conversion of a file in no item as the UI names an unknown title", async () => {
    active = [conversion(7, 14, { height: 720 })];
    open({ [`GET /media-files/${uid(14)}`]: { ...file(14, 0), itemId: undefined } });
    await until(() => bars().length === 1);
    expect(bars()).toEqual([["Untitled · Download · 720p · Queued", "0"]]);
  });

  it("opens without the conversions when they fail to load", async () => {
    tasks = [scan];
    open({ "GET /conversions": () => new Response("{}", { status: 500 }) });
    await until(() => bars().length === 1);
    expect(bars()).toEqual([["Scan Movies", "50"]]);
  });

  it("says Nothing running with neither", async () => {
    open();
    expect((await region("Running tasks")).textContent).toContain("Nothing running.");
    expect(bars()).toEqual([]);
  });

  it("follows the conversions on the poll", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    open();
    expect((await region("Running tasks")).textContent).toContain("Nothing running.");
    active = [
      conversion(6, 13, {
        status: "converting",
        verdict: "audio_transcode",
        container: "m4a",
        bitrate: 256_000,
        progress: 0.5,
      }),
    ];
    await tick(5000);
    await until(() => bars().length === 1);
    expect(bars()).toEqual([["Blue Monday · Download · 256 kbps", "50"]]);
    active = [];
    await tick(5000);
    await until(async () =>
      (await region("Running tasks")).textContent!.includes("Nothing running."),
    );
  });
});
