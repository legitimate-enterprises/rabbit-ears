// The Tasks page over a mocked API: pausing, polling, sorting and the running, scheduled and
// history cards.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, json, page, renderAdmin, shell, until } from "../test-support";

const settings = { serverName: "Den", tasksPaused: false };
const task = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
  id: uid(id),
  name,
  kind: "metadata",
  enabled: true,
  intervalSeconds: 3600,
  nextRunAt: "2099-01-01T00:00:00Z",
  createdAt: "",
  ...extra,
});
const ran = (id: number, status: string, extra: Record<string, unknown> = {}) => ({
  id: uid(id),
  taskId: uid(id),
  status,
  progress: status === "running" ? 0.4 : 1,
  startedAt: "2026-01-01T00:00:00Z",
  ...extra,
});

let list: Record<string, unknown>[];
let runs: Record<string, unknown[]>;
const open = (extra = {}) =>
  renderAdmin(
    "/tasks",
    shell({
      "GET /tasks": () => page(list),
      "GET /settings": settings,
      ...Object.fromEntries(
        Array.from({ length: 6 }, (_, i) => [
          `GET /tasks/${uid(i + 1)}/runs`,
          () => page(runs[uid(i + 1)] ?? []),
        ]),
      ),
      ...extra,
    }),
  );
const region = (name: string) => screen.findByRole("region", { name });
const order = async () =>
  [...(await region("Scheduled")).querySelectorAll("tbody tr")].map(
    (r) => r.querySelector("b")?.textContent,
  );
const sortBy = (n: string) =>
  userEvent.click(
    within(document.querySelector("[aria-label='Scheduled']")!).getByRole("button", { name: n }),
  );
const count = (key: string) => calls.filter((c) => c.key.startsWith(key)).length;
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  list = [];
  runs = {};
});
afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
});

describe("tasks", () => {
  it("Pause all pauses scheduled runs, and Resume all undoes it", async () => {
    let paused = false;
    open({
      "GET /settings": () => ({ ...settings, tasksPaused: paused }),
      "PUT /settings": (b: unknown) => {
        paused = (b as { tasksPaused: boolean }).tasksPaused;
        return { ...settings, tasksPaused: paused };
      },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Pause all" }));
    expect(await screen.findByRole("button", { name: "Resume all" })).toBeTruthy();
    expect(calls.find((c) => c.key === "PUT /settings")?.body).toEqual({
      serverName: "Den",
      tasksPaused: true,
    });
    expect(document.querySelector(".head")?.textContent).toContain("Paused");
    expect(
      screen.getByText("Scheduled and file-change runs wait until you resume. Run now still runs."),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Resume all" }));
    await screen.findByRole("button", { name: "Pause all" });
    expect(calls.filter((c) => c.key === "PUT /settings").at(-1)?.body).toEqual({
      serverName: "Den",
      tasksPaused: false,
    });
    expect(document.querySelector(".head")?.textContent).not.toContain("Paused");
  });

  it("counts running, scheduled and failed tasks under the title", async () => {
    list = [
      task(1, "Alpha", { lastRun: ran(1, "running") }),
      task(2, "Bravo", { lastRun: ran(2, "failed", { error: "x" }) }),
      task(3, "Charlie"),
    ];
    open();
    expect(await screen.findByText("1 running - 3 scheduled - 1 failed")).toBeTruthy();
  });

  it("polls only while visible", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let n = 0;
    open({ "GET /tasks": () => page([task(1, `Poll ${++n}`)]) });
    await screen.findByText("Poll 1", { selector: "b" });
    const first = n;
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await tick(10_000);
    expect(n).toBe(first);
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await tick(5000);
    await screen.findByText(`Poll ${first + 1}`, { selector: "b" });
  });

  it("a failed task offers Try again with its error", async () => {
    const lastRun = ran(1, "failed", { error: "TMDB 429" });
    const t = task(1, "Refresh metadata", { lastRun });
    list = [t];
    runs[uid(1)] = [lastRun];
    open({ [`POST /tasks/${uid(1)}/runs`]: json(t, 202) });
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await until(() => count(`POST /tasks/${uid(1)}/runs`) === 1);
    expect(document.body.textContent).toContain("TMDB 429");
    // History says what ran, how it ended and why.
    expect(within(await region("History")).getByText(/- failed - TMDB 429/)).toBeTruthy();
  });

  it("Run now asks for a run and reads the page again; a running task cannot be run", async () => {
    list = [task(1, "Alpha"), task(2, "Bravo", { lastRun: ran(2, "running") })];
    open({ [`POST /tasks/${uid(1)}/runs`]: json(list[0], 202) });
    const rows = (await region("Scheduled")).querySelectorAll("tbody tr");
    const before = count("GET /tasks");
    const [alpha, bravo] = [...rows].map((r) => within(r as HTMLElement).getByRole("button"));
    expect((bravo as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(alpha);
    await until(() => count(`POST /tasks/${uid(1)}/runs`) === 1);
    await until(() => count("GET /tasks") > before);
  });

  it("sorts Scheduled by a clicked header, chronologically with never-run and disabled last", async () => {
    list = [
      task(1, "Bravo", {
        lastRun: ran(1, "succeeded", { startedAt: "2026-03-01T00:00:00Z" }),
        nextRunAt: "2099-03-01T00:00:00Z",
      }),
      task(2, "Alpha", { intervalSeconds: 86400, enabled: false }),
      task(3, "Charlie", {
        lastRun: ran(3, "succeeded", { startedAt: "2026-02-01T00:00:00Z" }),
        nextRunAt: "2099-02-01T00:00:00Z",
      }),
    ];
    open();
    expect(
      [...(await region("Scheduled")).querySelectorAll("th")].map((th) => th.textContent),
    ).toEqual(["Task", "Schedule", "Next run", "Last run", "Details", ""]);
    await sortBy("Task");
    expect(await order()).toEqual(["Alpha", "Bravo", "Charlie"]);
    await sortBy("Schedule");
    expect(await order()).toEqual(["Bravo", "Charlie", "Alpha"]);
    await sortBy("Details");
    expect(await order()).toEqual(["Charlie", "Bravo", "Alpha"]);
    await sortBy("Next run");
    expect(await order()).toEqual(["Charlie", "Bravo", "Alpha"]);
    await sortBy("Next run");
    expect(await order()).toEqual(["Alpha", "Bravo", "Charlie"]);
    expect(screen.getAllByRole("button", { name: "Run now" }).length).toBeGreaterThan(0);
  });

  it("shows the next run as Queued once a run is requested, and Disabled for a task that is off", async () => {
    list = [
      task(1, "Alpha", { runRequestedAt: "2026-01-01T00:00:00Z" }),
      task(2, "Bravo", { enabled: false }),
    ];
    open();
    const rows = [...(await region("Scheduled")).querySelectorAll("tbody tr")];
    expect(rows[0].textContent).toContain("Queued");
    expect(rows[1].textContent).toContain("Disabled");
    expect(rows[0].textContent).toContain("Hourly");
    expect(rows[0].textContent).toContain("Never");
  });

  it("keeps the Scheduled sort through the page's refresh", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    list = [task(1, "Alpha"), task(2, "Bravo")];
    open();
    await order();
    await sortBy("Task");
    await sortBy("Task");
    expect(await order()).toEqual(["Bravo", "Alpha"]);
    const before = count("GET /tasks");
    await tick(5000);
    await until(() => count("GET /tasks") > before);
    expect(await order()).toEqual(["Bravo", "Alpha"]);
    expect(
      screen.getByRole("button", { name: "Task" }).closest("th")!.getAttribute("aria-sort"),
    ).toBe("descending");
  });

  it("says the time a running task has left beside its bar, and nothing without an estimate", async () => {
    list = [
      task(1, "Seek previews", { lastRun: ran(1, "running", { secondsLeft: 2 * 3600 + 8 * 60 }) }),
      task(2, "Local metadata", { lastRun: ran(2, "running") }),
    ];
    open();
    const card = await region("Running");
    expect(
      [...card.querySelectorAll(".card > div")].map((r) => r.firstElementChild?.textContent),
    ).toEqual(["Seek previews about 2 h 10 min left", "Local metadata"]);
    expect(within(card).getAllByRole("progressbar")).toHaveLength(2);
  });

  it("says nothing runs and nothing ran yet", async () => {
    open();
    expect((await region("Running")).textContent).toContain("Nothing running.");
    expect((await region("History")).textContent).toContain("No runs yet.");
    expect((await region("Scheduled")).textContent).toContain("No tasks.");
  });

  it("shows what a scan did in Scheduled, History and the dashboard", async () => {
    const run = ran(3, "succeeded", { summary: "2 shows, 6 episodes added" });
    list = [task(2, "Scan Shows", { kind: `scan:${uid(6)}`, lastRun: run })];
    runs[uid(2)] = [run];
    open();
    await waitFor(() =>
      expect(document.body.textContent!.split("2 shows, 6 episodes added").length - 1).toBe(2),
    );
    expect(within(await region("History")).getByText("2 shows, 6 episodes added")).toBeTruthy();
  });

  it("lists the newest runs of every task, twenty at most", async () => {
    list = [task(1, "Alpha"), task(2, "Bravo")];
    runs[uid(1)] = Array.from({ length: 5 }, (_, i) =>
      ran(10 + i, "succeeded", { id: uid(10 + i), startedAt: `2026-01-0${i + 1}T00:00:00Z` }),
    );
    runs[uid(2)] = Array.from({ length: 5 }, (_, i) =>
      ran(20 + i, "failed", {
        id: uid(20 + i),
        error: `e${i}`,
        startedAt: `2026-02-0${i + 1}T00:00:00Z`,
      }),
    );
    open();
    const rows = (await region("History")).querySelectorAll(".card > div");
    expect(rows).toHaveLength(10);
    expect(rows[0].textContent).toContain("Bravo");
    expect(rows[0].textContent).toContain("- failed - e4");
  });
});
