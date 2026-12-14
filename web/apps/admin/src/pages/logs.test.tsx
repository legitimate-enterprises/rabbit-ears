// The Logs page over a mocked API: filters, details, paging and download.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, page, renderAdmin, shell, until } from "../test-support";

const entries = [
  {
    id: uid(3),
    at: "2026-03-01T12:02:00Z",
    level: "info",
    source: "playback",
    message: "Session 7 started: video_transcode",
    sessionId: uid(7),
    ffmpegCommand: "ffmpeg -i /m/a.mkv out.m3u8",
    transcodeReason: "HEVC Main10 is not decodable here",
  },
  {
    id: uid(2),
    at: "2026-03-01T12:01:00Z",
    level: "warn",
    source: "tmdb",
    message: "TMDB returned 429",
  },
  {
    id: uid(1),
    at: "2026-03-01T12:00:00Z",
    level: "error",
    source: "task",
    message: "Task failed",
  },
];
const reported = {
  id: uid(4),
  at: "2026-03-01T12:03:00Z",
  level: "error",
  source: "client",
  message: "<img src=x onerror=alert(1)> Home failed",
  client: {
    platform: "ios",
    appVersion: "1.4.7",
    osVersion: "iOS 27.1",
    context: "home",
    detail: "TypeError: x is undefined\n  at render",
    deviceId: uid(9),
    deviceName: "Kitchen iPad",
    profileId: uid(5),
    profileName: "Kid",
  },
};

const open = (routes = {}) =>
  renderAdmin("/logs", shell({ "GET /logs": page(entries), ...routes }));
const rows = () => within(document.querySelector("tbody")!).getAllByRole("row");
const choose = (label: string, value: string) =>
  userEvent.selectOptions(screen.getByLabelText(label), value);
const logCalls = () => calls.filter((c) => c.key === "GET /logs");
const lastQuery = () => new URLSearchParams(logCalls().at(-1)!.query);
const show = () => userEvent.click(screen.getByRole("button", { name: "Show details" }));
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe("logs", () => {
  it("lists entries newest first with level tags, and hides details until asked", async () => {
    open();
    await until(() => screen.queryByText("TMDB returned 429"));
    expect(rows()).toHaveLength(3);
    expect(rows()[0].textContent).toContain("Session 7 started");
    expect(rows()[1].querySelector(".tag.warn")?.textContent).toBe("Warning");
    expect(rows()[2].querySelector(".tag.err")?.textContent).toBe("Error");
    expect(document.querySelector("pre")).toBeNull();
    expect(screen.getByText("3 entries")).toBeTruthy();

    await show();
    expect(document.querySelector("pre")?.textContent).toBe("ffmpeg -i /m/a.mkv out.m3u8");
    expect(document.querySelector("tr.detail")?.textContent).toContain(
      "HEVC Main10 is not decodable",
    );
    const toggle = screen.getByRole("button", { name: "Hide details" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(toggle);
    expect(document.querySelector("pre")).toBeNull();
  });

  it("names the objects an entry refers to, and never reads its text or names as HTML", async () => {
    const forged = '<img src=x onerror="alert(1)"> [profile ' + uid(5) + "]";
    open({
      "GET /logs": page([
        {
          ...entries[1],
          message: "flattened",
          parts: [
            { text: "Moved " },
            { ref: { kind: "profile", id: uid(4), name: forged } },
            { text: " to household " + forged + " in session " },
            { ref: { kind: "session", id: "0193abcd-0000-7000-8000-000000000001", name: "" } },
          ],
        },
        entries[2],
      ]),
    });
    await until(() => rows().length === 2);
    const [ref, legacy] = rows().map((r) => r.lastElementChild!);
    const spans = ref.querySelectorAll("span.ref");
    expect(spans).toHaveLength(2);
    expect(spans[0].textContent).toBe(forged);
    expect(spans[0].getAttribute("title")).toBe(`Profile · ${uid(4)}`);
    expect(spans[1].textContent).toBe("0193abcd");
    expect(spans[1].getAttribute("title")).toBe("Session · 0193abcd-0000-7000-8000-000000000001");
    expect(ref.textContent).toBe(`Moved ${forged} to household ${forged} in session 0193abcd`);
    expect(ref.querySelector("img")).toBeNull();
    expect(legacy.textContent).toBe("Task failed");
    expect(legacy.querySelector("span.ref")).toBeNull();
  });

  it("dates the rows of a window longer than a day, and only times the shorter ones", async () => {
    open();
    await until(() => rows().length === 3);
    const at = () => rows()[0].querySelector("td")?.textContent;
    expect(at()).toBe(new Date(entries[0].at).toLocaleTimeString());
    await choose("Time", "week");
    await until(() => at() === new Date(entries[0].at).toLocaleString());
  });

  it("sends the level, source and search filters and says when nothing matches", async () => {
    open({
      "GET /logs": (_b: unknown, url: URL) =>
        page(url.searchParams.get("q") === "zzz" ? [] : entries),
    });
    await until(() => rows().length === 3);
    expect(lastQuery().get("since")).toBeTruthy();
    expect(lastQuery().has("level")).toBe(false);
    await choose("Level", "warn");
    await choose("Source", "tmdb");
    await until(() => lastQuery().get("source") === "tmdb");
    expect(lastQuery().get("level")).toBe("warn");
    await userEvent.type(screen.getByLabelText("Search messages"), " zzz ");
    // The text is sent 300 ms after the last keystroke, trimmed.
    expect(logCalls().some((c) => new URLSearchParams(c.query).has("q"))).toBe(false);
    await until(() => lastQuery().get("q") === "zzz", 2000);
    expect(await screen.findByText("No entries match.")).toBeTruthy();
    expect(screen.getByText("0 entries")).toBeTruthy();
  });

  it("shows a client's entry by platform, with where it came from in its details, as text", async () => {
    open({ "GET /logs": page([reported, ...entries]) });
    await until(() => rows().length === 4);
    const row = rows()[0];
    expect(row.children[2].textContent).toBe("iOS app");
    expect(row.textContent).toContain("<img src=x onerror=alert(1)> Home failed");
    expect(document.querySelector("tbody img")).toBeNull();
    await userEvent.click(within(row).getByRole("button", { name: "Show details" }));
    const detail = document.querySelector("tr.detail")!;
    expect(detail.textContent).toContain("Rabbit Ears 1.4.7 on iOS 27.1");
    expect(detail.textContent).toContain("Kitchen iPad");
    expect(detail.textContent).toContain("Kid");
    expect(detail.textContent).toContain("home");
    expect(detail.querySelector("pre")?.textContent).toBe("TypeError: x is undefined\n  at render");
  });

  it("shows a troubleshooting report under its own level, its text in full, and filters to reports", async () => {
    const text = Array.from({ length: 80 }, (_, i) => `Line ${i}: ${"ok ".repeat(10)}`).join("\n");
    const report = {
      ...reported,
      level: "troubleshooting",
      message: "Troubleshooting report",
      client: { ...reported.client, context: "troubleshooting", detail: text },
    };
    open({ "GET /logs": page([report, ...entries]) });
    await until(() => rows().length === 4);
    const tag = rows()[0].querySelector(".tag")!;
    expect(tag.textContent).toBe("Troubleshooting");
    expect(tag.classList.contains("report")).toBe(true);
    expect(tag.classList.contains("err")).toBe(false);
    await userEvent.click(within(rows()[0]).getByRole("button", { name: "Show details" }));
    expect(document.querySelector("tr.detail pre.report")?.textContent).toBe(text);
    await choose("Level", "troubleshooting");
    await until(() => lastQuery().get("level") === "troubleshooting");
  });

  it("says a client's device and profile are gone once they are", async () => {
    const { platform, appVersion, osVersion, context } = reported.client;
    open({
      "GET /logs": page([{ ...reported, client: { platform, appVersion, osVersion, context } }]),
    });
    await until(() => rows().length === 1);
    await show();
    const detail = document.querySelector("tr.detail")!;
    expect(detail.textContent).toContain("Device: removed");
    expect(detail.textContent).toContain("Profile: removed");
    expect(detail.querySelector("pre")).toBeNull();
  });

  it("filters to clients' entries and to one platform", async () => {
    open({ "GET /logs": page([reported]) });
    await until(() => rows().length === 1);
    await choose("Platform", "android");
    await until(() => lastQuery().get("platform") === "android");
    await choose("Source", "client");
    await until(() => lastQuery().get("source") === "client");
    expect(lastQuery().get("platform")).toBe("android");
    await choose("Platform", "");
    await until(() => !lastQuery().has("platform"));
    expect(lastQuery().get("source")).toBe("client");
  });

  it("a slow answer for an older filter never replaces the newer one", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    open({
      "GET /logs": async (_b: unknown, url: URL) => {
        if (url.searchParams.get("level") === "warn") await gate;
        return page(
          entries.filter(
            (e) => !url.searchParams.has("level") || e.level === url.searchParams.get("level"),
          ),
        );
      },
    });
    await until(() => rows().length === 3);
    await choose("Level", "warn");
    await choose("Level", "error");
    await until(() => rows().length === 1 && rows()[0].textContent!.includes("Task failed"));
    release();
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(document.querySelector("tbody")?.textContent).toContain("Task failed");
    expect(document.querySelector("tbody")?.textContent).not.toContain("TMDB returned 429");
  });

  it("Load older fetches the next page, and Download asks for the filtered text", async () => {
    const urls: URL[] = [];
    let downloaded = new URL("http://x");
    const link = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    URL.createObjectURL = () => "blob:x";
    URL.revokeObjectURL = () => {};
    open({
      "GET /logs": (_b: unknown, url: URL) => {
        urls.push(url);
        return url.searchParams.get("offset") === "100"
          ? page([
              {
                id: uid(0),
                at: "2026-03-01T11:00:00Z",
                level: "info",
                source: "scan",
                message: "Older entry",
              },
            ])
          : { items: entries, nextOffset: 100 };
      },
      "GET /logs/download": (_b: unknown, url: URL) => {
        downloaded = url;
        return new Response("line\n", { status: 200, headers: { "content-type": "text/plain" } });
      },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Load older" }));
    await screen.findByText("Older entry");
    expect(screen.getByText("4 entries")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load older" })).toBeNull();
    await choose("Level", "error");
    await until(() => urls.at(-1)!.searchParams.get("level") === "error");
    await userEvent.click(screen.getByRole("button", { name: "Download" }));
    await waitFor(() => expect(link).toHaveBeenCalledTimes(1));
    expect(calls.filter((c) => c.key === "GET /logs/download")).toHaveLength(1);
    expect(downloaded.searchParams.get("level")).toBe("error");
    link.mockRestore();
  });

  it("marks more entries with a plus", async () => {
    open({ "GET /logs": { items: entries, nextOffset: 100 } });
    expect(await screen.findByText("3+ entries")).toBeTruthy();
  });

  it("follows today's log live, until a search, an older page or another window is chosen", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    open();
    await until(() => rows().length === 3);
    const n = () => logCalls().length;
    const first = n();
    await tick(5000);
    await until(() => n() === first + 1);
    await choose("Time", "hour");
    await until(() => n() > first + 1);
    const hour = n();
    // Another window than today's does not follow.
    await tick(10_000);
    expect(n()).toBe(hour);
  });
});
