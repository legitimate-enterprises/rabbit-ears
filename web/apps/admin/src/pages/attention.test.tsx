// The Needs attention page and its nav item over a mocked API.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, json, none, page, renderAdmin, shell, until } from "../test-support";

const at = "2026-11-16T08:00:00Z";

const conflicting = {
  id: uid(1),
  libraryId: uid(2),
  itemId: uid(7),
  itemKind: "show",
  title: "The Office",
  reason: "conflicting_identity",
  raisedAt: at,
  evidence: [
    {
      role: "stated",
      provider: "tvdb",
      externalId: "78107",
      path: "/tv/The Office (2001) {tvdb-78107}",
    },
    { role: "current", provider: "tmdb", externalId: "2316", title: "The Office", year: 2005 },
    {
      role: "candidate",
      provider: "tmdb",
      externalId: "2996",
      title: "The Office",
      year: 2001,
      country: "GB",
    },
  ],
};
const tied = {
  id: uid(2),
  libraryId: uid(1),
  itemId: uid(8),
  itemKind: "movie",
  title: "Crash",
  reason: "tied_candidates",
  raisedAt: at,
  evidence: [
    {
      role: "candidate",
      provider: "tmdb",
      externalId: "20",
      title: "Crash",
      year: 1996,
      country: "CA",
    },
    {
      role: "candidate",
      provider: "tmdb",
      externalId: "21",
      title: "Crash",
      year: 2004,
      country: "US",
    },
  ],
};
const moved = {
  id: uid(3),
  libraryId: uid(1),
  itemId: uid(9),
  itemKind: "movie",
  title: "Heat",
  reason: "ambiguous_move",
  raisedAt: at,
  evidence: [
    { role: "stated", path: "/movies/Heat.mkv" },
    { role: "candidate", path: "/movies/Heat (1995).mkv" },
    { role: "candidate", path: "/movies/Heat (1995) alt.mkv" },
  ],
};
const bare = {
  id: uid(4),
  libraryId: uid(1),
  title: "Mystery",
  path: "/movies/mystery.mkv",
  reason: "no_match",
  raisedAt: at,
  evidence: [],
};
const file = (id: number, over: Record<string, unknown>) => ({
  id: uid(id),
  itemId: uid(8),
  libraryId: uid(1),
  sizeBytes: 1,
  fileModifiedAt: at,
  tracks: [],
  chapters: [],
  ...over,
});
const noDuration = file(21, {
  path: "/movies/Election Night.mkv",
  title: "Election Night",
  probedAt: at,
});
const unreadable = file(22, {
  path: "/tv/Old Show/S01E01.avi",
  libraryId: uid(2),
  title: "Pilot",
  probeFailedAt: at,
  probeError:
    "ffprobe /tv/Old Show/S01E01.avi: exit status 1: [avi @ 0x7795018000] header parsing failed\n/tv/Old Show/S01E01.avi: Invalid data found when processing input\n",
});
const missing = file(23, { path: "/movies/Gone.mkv", title: "Gone", missingAt: at });
const run = (status: string, error?: string) => ({
  id: uid(1),
  taskId: uid(1),
  status,
  progress: 0,
  startedAt: at,
  error,
});
const scanMovies = {
  id: uid(2),
  name: "Scan Movies",
  kind: `scan:${uid(1)}`,
  enabled: true,
  createdAt: at,
  lastRun: run("succeeded"),
};
const refresh = {
  id: uid(5),
  name: "Refresh metadata",
  kind: "metadata",
  enabled: true,
  createdAt: at,
  lastRun: run("failed", "TMDB rate limit"),
};
const conversion = {
  id: uid(4),
  mediaFileId: uid(11),
  status: "failed",
  verdict: "video_transcode",
  container: "mp4",
  height: 1080,
  bitrate: 0,
  sizeBytes: 0,
  estimated: true,
  progress: 0,
  downloads: 1,
  error: "ffmpeg exited with status 1",
  createdAt: at,
  finishedAt: at,
};

let reviews: unknown[];
let problems: Record<string, unknown[]>;
let tasks: unknown[];
let conversions: unknown[];
const counts = () => ({
  identity: reviews.length,
  unstreamable: problems.no_duration.length + problems.unreadable.length,
  missing: problems.missing.length,
  failed:
    tasks.filter((t) => (t as typeof refresh).lastRun?.status === "failed").length +
    conversions.length,
});
const open = (path = "/attention", extra = {}) =>
  renderAdmin(
    path,
    shell({
      "GET /attention": () => counts(),
      "GET /identity-reviews": () => page(reviews),
      "GET /media-files": (_: unknown, url: URL) =>
        page(problems[url.searchParams.get("problem")!]),
      "GET /tasks": () => page(tasks),
      "GET /conversions": () => page(conversions),
      "GET /libraries": page([
        { id: uid(1), name: "Movies", kind: "movies" },
        { id: uid(2), name: "TV", kind: "tv" },
      ]),
      [`GET /media-files/${uid(11)}`]: file(11, { path: "/movies/Dune.mkv" }),
      [`GET /items/${uid(8)}`]: {
        id: uid(8),
        kind: "movie",
        parsedTitle: "dune",
        metadata: { title: "Dune: Part Two" },
      },
      ...extra,
    }),
  );

const nav = () =>
  within(screen.getByRole("navigation", { name: "Admin" }))
    .getAllByRole("link")
    .map((a) => a.textContent);
const card = (name: string) => screen.queryByRole("region", { name });
const need = (name: string) => within(card(name)!);
const rowsOf = (name: string) => within(card(name)!).getAllByRole("row").slice(1);
const count = (key: string) => calls.filter((c) => c.key.startsWith(key)).length;
const yes = () =>
  userEvent.click(
    within(screen.getByRole("dialog", { name: "Are you sure?" })).getByRole("button", {
      name: "Yes",
    }),
  );

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  reviews = [conflicting, tied, moved];
  problems = { no_duration: [noDuration], unreadable: [unreadable], missing: [missing] };
  tasks = [scanMovies, refresh];
  conversions = [conversion];
});
afterEach(() => vi.useRealTimers());

describe("needs attention nav", () => {
  it("is hidden while nothing needs attention, and its page says so", async () => {
    reviews = [];
    problems = { no_duration: [], unreadable: [], missing: [] };
    tasks = [scanMovies];
    conversions = [];
    open();
    expect(await screen.findByText("Nothing needs attention.")).toBeTruthy();
    expect(nav().some((t) => t?.startsWith("Needs attention"))).toBe(false);
    expect(screen.queryAllByRole("region")).toHaveLength(0);
  });

  it("shows second with the count, and follows it on the poll", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    open("/libraries", { "GET /libraries": page([]), "GET /tasks": () => page([]) });
    // The link shows once the count is read; until then the second link is Libraries.
    await until(() => nav()[1] === "Needs attention8");
    reviews = [];
    problems = { no_duration: [], unreadable: [], missing: [] };
    tasks = [scanMovies];
    conversions = [];
    await act(() => vi.advanceTimersByTimeAsync(5000));
    await until(() => !nav().some((t) => t?.startsWith("Needs attention")));
  });
});

describe("needs attention page", () => {
  it("sums the groups under the title and shows each card with its rows", async () => {
    open();
    await screen.findByRole("heading", { name: "Needs attention" });
    expect(await screen.findByText("3 identity · 2 playback · 1 missing · 2 failed")).toBeTruthy();
    const identity = need("Identity");
    expect(rowsOf("Identity")).toHaveLength(3);
    expect(identity.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Title",
      "Library",
      "Problem",
      "What was found",
      "",
    ]);
    expect([...card("Identity")!.querySelectorAll(".tag")].map((t) => t.textContent)).toEqual([
      "Conflicting ID",
      "Tied match",
      "Ambiguous move",
    ]);
    await waitFor(() =>
      expect(card("Identity")!.querySelector("h2 .count")?.textContent).toBe("3"),
    );
    expect(card("Identity")!.textContent).toContain("TVDB 78107");
    expect(card("Identity")!.textContent).toContain("Matched now to TMDB 2316, The Office (2005).");
    expect(card("Identity")!.textContent).toContain("Could be TMDB 2996, The Office (2001, GB).");
    const play = card("Cannot be streamed")!;
    expect([...play.querySelectorAll("td .tag")].map((t) => t.textContent)).toEqual([
      "No duration",
      "Unreadable",
    ]);
    await waitFor(() => expect(play.querySelector("h2 .count")?.textContent).toBe("2"));
    const why = [...play.querySelectorAll("td .sub")].at(-1)!;
    expect(why.textContent).toBe("Invalid data found when processing input");
    expect(why.getAttribute("title")).toContain("header parsing failed");
    expect(play.textContent).toContain("TV");
    expect(card("Missing")!.textContent).toContain("/movies/Gone.mkv");
    const failed = card("Failed")!;
    expect(failed.textContent).toContain("Refresh metadata");
    expect(failed.textContent).toContain("TMDB rate limit");
    expect(failed.textContent).toContain("Dune: Part Two · 1080p");
    expect(failed.textContent).toContain("ffmpeg exited with status 1");
    expect(within(failed).queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("hides each card without rows and leaves its group out of the sum", async () => {
    reviews = [];
    problems = { no_duration: [], unreadable: [], missing: [missing] };
    conversions = [];
    open();
    expect(await screen.findByText("1 missing · 1 failed")).toBeTruthy();
    expect(card("Identity")).toBeNull();
    expect(card("Cannot be streamed")).toBeNull();
    expect(card("Missing")).not.toBeNull();
    expect(card("Failed")).not.toBeNull();
  });

  it("says what a review with no evidence rests on, and Dismiss only", async () => {
    reviews = [bare];
    problems = { no_duration: [], unreadable: [], missing: [] };
    tasks = [];
    conversions = [];
    open();
    await screen.findByRole("region", { name: "Identity" });
    expect(card("Identity")!.textContent).toContain("Nothing on TMDB by this name.");
    expect(card("Identity")!.textContent).toContain("/movies/mystery.mkv");
    expect(
      within(rowsOf("Identity")[0])
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Dismiss"]);
  });
});

describe("needs attention actions", () => {
  const rematch = (body: unknown) => ({ id: uid(7), kind: "show", parsedTitle: "x", body });
  const buttons = (row: HTMLElement) =>
    within(row)
      .getAllByRole("button")
      .map((b) => b.textContent);

  it("rematches to the folder's ID, then reads the page and the nav count again", async () => {
    open("/attention", { [`PUT /items/${uid(7)}/metadata`]: rematch });
    await screen.findByRole("region", { name: "Identity" });
    await until(() => nav()[1] === "Needs attention8");
    const before = [count("GET /attention"), count("GET /identity-reviews")];
    expect(buttons(rowsOf("Identity")[0])).toEqual(["Use the folder's ID", "Keep match"]);
    reviews = [tied, moved];
    await userEvent.click(
      within(rowsOf("Identity")[0]).getByRole("button", { name: "Use the folder's ID" }),
    );
    await until(() => rowsOf("Identity").length === 2);
    expect(calls.find((c) => c.key === `PUT /items/${uid(7)}/metadata`)?.body).toEqual({
      provider: "tmdb",
      providerId: 2996,
      status: "matched",
      title: "The Office",
    });
    expect(count("GET /attention")).toBeGreaterThan(before[0]);
    expect(count("GET /identity-reviews")).toBeGreaterThan(before[1]);
    await until(() => nav()[1] === "Needs attention7");
  });

  it("offers each tied candidate by title, year and country", async () => {
    open("/attention", { [`PUT /items/${uid(8)}/metadata`]: rematch });
    await screen.findByRole("region", { name: "Identity" });
    const row = rowsOf("Identity")[1];
    expect(buttons(row)).toEqual(["Crash (1996, CA)", "Crash (2004, US)", "Dismiss"]);
    await userEvent.click(within(row).getByRole("button", { name: "Crash (2004, US)" }));
    await until(() => calls.some((c) => c.key === `PUT /items/${uid(8)}/metadata`));
    expect(calls.find((c) => c.key === `PUT /items/${uid(8)}/metadata`)?.body).toMatchObject({
      providerId: 21,
    });
  });

  it("dismisses a review, and offers only that for an ambiguous move", async () => {
    open("/attention", {
      [`PUT /identity-reviews/${uid(3)}`]: (b: unknown) => ({ ...moved, body: b }),
    });
    await screen.findByRole("region", { name: "Identity" });
    const row = rowsOf("Identity")[2];
    expect(buttons(row)).toEqual(["Dismiss"]);
    expect(row.textContent).toContain("/movies/Heat (1995) alt.mkv");
    await userEvent.click(within(row).getByRole("button", { name: "Dismiss" }));
    await until(() => calls.some((c) => c.key === `PUT /identity-reviews/${uid(3)}`));
    expect(calls.find((c) => c.key === `PUT /identity-reviews/${uid(3)}`)?.body).toEqual({
      dismissed: true,
    });
  });

  it("reads a file again", async () => {
    open("/attention", { [`POST /media-files/${uid(22)}/probe`]: none });
    await screen.findByRole("region", { name: "Cannot be streamed" });
    const before = count("GET /attention");
    await userEvent.click(
      within(rowsOf("Cannot be streamed")[1]).getByRole("button", { name: "Read again" }),
    );
    await until(() => count(`POST /media-files/${uid(22)}/probe`) === 1);
    await until(() => count("GET /attention") > before);
  });

  it("scans a missing file's library and removes its record after asking in the page", async () => {
    open("/attention", {
      [`POST /tasks/${uid(2)}/runs`]: scanMovies,
      [`DELETE /media-files/${uid(23)}`]: none,
    });
    await screen.findByRole("region", { name: "Missing" });
    await userEvent.click(within(rowsOf("Missing")[0]).getByRole("button", { name: "Scan now" }));
    await until(() => count(`POST /tasks/${uid(2)}/runs`) === 1);
    await userEvent.click(within(rowsOf("Missing")[0]).getByRole("button", { name: "Remove" }));
    expect(screen.getByRole("dialog", { name: "Are you sure?" }).textContent).toContain(
      "Remove the record of Gone.mkv? Its title goes with its last file.",
    );
    expect(count(`DELETE /media-files/${uid(23)}`)).toBe(0);
    problems.missing = [];
    await yes();
    await until(() => count(`DELETE /media-files/${uid(23)}`) === 1);
    await until(() => !card("Missing"));
  });

  it("runs a failed task again and removes a failed conversion", async () => {
    open("/attention", {
      [`POST /tasks/${uid(5)}/runs`]: refresh,
      [`DELETE /conversions/${uid(4)}`]: none,
    });
    await screen.findByRole("region", { name: "Failed" });
    await userEvent.click(need("Failed").getByRole("button", { name: "Run now" }));
    await until(() => count(`POST /tasks/${uid(5)}/runs`) === 1);
    const row = rowsOf("Failed").find((r) => r.textContent?.includes("Dune"))!;
    await userEvent.click(within(row).getByRole("button", { name: "Remove" }));
    conversions = [];
    await yes();
    await until(() => count(`DELETE /conversions/${uid(4)}`) === 1);
    await until(() => !card("Failed")!.textContent!.includes("Dune"));
  });

  it("shows a failed action in the page and lets the button be pressed again", async () => {
    open("/attention", {
      [`PUT /identity-reviews/${uid(1)}`]: () => json({ code: "internal", message: "boom" }, 500),
    });
    await screen.findByRole("region", { name: "Identity" });
    await userEvent.click(need("Identity").getByRole("button", { name: "Keep match" }));
    expect((await screen.findByRole("alert")).textContent).toBe("boom");
    await until(
      () =>
        !need("Identity").getByRole<HTMLButtonElement>("button", { name: "Keep match" }).disabled,
    );
  });
});
