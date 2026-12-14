import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  api,
  leavePlayer,
  quiet,
  scanSoon,
  seed,
  seedEditions,
  seedTV,
  signIn,
} from "../../../playwright/support";

test.describe.configure({ mode: "serial" });
test.beforeEach(({ page }) => page.addInitScript(quiet));
test.afterEach(leavePlayer);

type Headers = { Authorization: string };

const movies = async (request: APIRequestContext, headers: Headers) =>
  (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items as {
    id: string;
    parsedTitle: string;
  }[];
const profile = async (request: APIRequestContext, headers: Headers) =>
  (await (await request.get(`${api}/me`, { headers })).json()).account.id as string;
const more = (page: Page) => page.getByRole("button", { name: "More" });
const menu = (page: Page) => page.getByRole("menu", { name: "More" });
const pill = (page: Page) => page.getByRole("button", { name: /Playback quality/ });
const time = (page: Page) => page.evaluate(() => document.querySelector("video")?.currentTime ?? 0);

/** Answers the Add to playlist dialog: the playlist, made the first time. */
async function fillAdd(page: Page, list: string) {
  const dlg = page.getByRole("dialog", { name: "Add to playlist" });
  await expect(dlg.getByText("Loading")).toBeHidden();
  const existing = dlg.getByRole("button", { name: list, exact: true });
  if (await existing.count()) await existing.click();
  else {
    await dlg.getByLabel("New playlist").fill(list);
    await dlg.getByRole("button", { name: "Create and add" }).click();
  }
  await expect(dlg).toBeHidden();
}

/** Adds the page's title to the playlist from its More menu. */
async function addToList(page: Page, list: string) {
  await more(page).click();
  await menu(page).getByRole("menuitem", { name: "Add to playlist" }).click();
  await fillAdd(page, list);
}

async function playlistOf(
  request: APIRequestContext,
  headers: Headers,
  name: string,
  kind: string,
) {
  const base = `${api}/profiles/${await profile(request, headers)}/playlists`;
  const all = (await (await request.get(`${base}?kind=${kind}`, { headers })).json()).items;
  return {
    id: all.find((p: { name: string }) => p.name === name)?.id as string,
    remove: async () => {
      for (const p of all.filter((x: { name: string }) => x.name === name))
        await request.delete(`${base}/${p.id}`, { headers });
    },
  };
}

test("a movie's details name the server's playability verdict, and Resume follows the saved position", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const me = await profile(request, headers);
  const { id } = (await movies(request, headers)).find((m) => /h264-high41/.test(m.parsedTitle))!;
  // A position an earlier spec or browser left near the 10 s fixture's end would resume into watched.
  await request.delete(`${api}/profiles/${me}/watch-state/${id}`, { headers });
  await signIn(page);
  // The server copies only what the client reports this browser decodes in hardware; one
  // that decodes H.264 in software, as on a machine without a GPU decoder, is given a
  // conversion. The report is the client's own, read from the module the page loaded.
  const { decoder } = (await page.evaluate(
    'import("/src/player/device.ts").then((m) => m.deviceSnapshot())',
  )) as { decoder: { videoCodecs: { codec: string; hardware?: boolean }[] } };
  const hardware = decoder.videoCodecs.some((c) => c.codec === "h264" && c.hardware);
  await page.goto(`/movie/${id}`);
  await expect(page.locator(".fmt")).toBeVisible();
  await expect(page.locator(".tag")).toHaveCount(0);
  await expect(
    page.getByText(hardware ? "Direct play on this device" : "Converted for this device"),
  ).toBeVisible();
  await page.getByRole("link", { name: "Play", exact: true }).click();

  await expect(pill(page)).toContainText(hardware ? "Direct play" : "Video transcode");
  await expect.poll(() => time(page), { timeout: 30_000 }).toBeGreaterThan(5);
  await page.mouse.move(400, 300);
  await page.getByRole("button", { name: "Pause" }).click();
  const at = await time(page);
  await expect(async () => {
    const w = await request.get(`${api}/profiles/${me}/watch-state/${id}`, { headers });
    expect((await w.json()).positionMs).toBeGreaterThan(Math.max(0, at * 1000 - 2000));
  }).toPass({ timeout: 10_000 });

  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/movie/${id}$`));
  await expect(page.getByRole("link", { name: "Resume" })).toBeVisible();
  await page.getByRole("button", { name: "More" }).click();
  await expect(menu(page).getByRole("menuitem", { name: "Start over" })).toHaveAttribute(
    "href",
    `/play/${id}?pos=0`,
  );
});

test("a started movie's details show how much of it is watched", async ({ page, request }) => {
  const headers = await seed(request);
  const me = await profile(request, headers);
  // The shared fixtures are all under a minute, which a scan gives no runtime; this movie runs 2.
  const dir = mkdtempSync(join(tmpdir(), "rabbit-ears-watched-"));
  execFileSync("ffmpeg", [
    ...["-v", "error", "-f", "lavfi", "-i", "color=size=64x36:rate=1:duration=120"],
    ...["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"],
    join(dir, "Long Walk (2003).mp4"),
  ]);
  const lib = await (
    await request.post(`${api}/libraries`, { headers, data: { name: "Walks", kind: "movies" } })
  ).json();
  try {
    await request.post(`${api}/libraries/${lib.id}/folders`, { headers, data: { path: dir } });
    let movie: { id: string } | undefined;
    await expect(async () => {
      await scanSoon(request, headers, lib.id);
      const items = (await (await request.get(`${api}/items?kind=movie`, { headers })).json())
        .items;
      movie = items.find(
        (i: { parsedTitle: string; metadata?: { runtimeMinutes?: number } }) =>
          i.parsedTitle === "Long Walk" && i.metadata?.runtimeMinutes === 2,
      );
      expect(movie).toBeTruthy();
    }).toPass({ timeout: 80_000, intervals: [2000] });
    await request.put(`${api}/profiles/${me}/watch-state/${movie!.id}`, {
      headers,
      data: { positionMs: 30_000, watched: false },
    });
    await signIn(page);
    await page.goto(`/movie/${movie!.id}`);
    await expect(page.getByRole("link", { name: "Resume" })).toBeVisible();
    await expect(
      page.locator(".detail").getByRole("img", { name: "25 percent watched" }),
    ).toBeVisible();
    await expect(page.locator(".meta .amber")).toHaveText(/ left$/);
  } finally {
    await request.delete(`${api}/libraries/${lib.id}`, { headers });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a title with no credits or collections goes from its header to its details", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const toy = (await movies(request, headers)).find((m) => m.parsedTitle === "Toy Story")!;
  await signIn(page);
  await page.goto(`/movie/${toy.id}`);
  await expect(page.getByRole("heading", { level: 1, name: /^Toy Story/ })).toBeVisible();
  // The server's playability answer, not a guess in the browser.
  await expect(page.getByText(/^(Direct play on|Converted for) this device$/)).toBeVisible();
  // The fixtures carry no TMDB credits or collections, so nothing relates.
  await expect(page.locator(".detail + section")).toHaveAttribute("aria-label", "Details");
});

test("a movie of two editions adds and plays the edition chosen", async ({ page, request }) => {
  const headers = await seed(request);
  const movie = await seedEditions(request, headers);
  const extended = movie.editions.find((e) => e.name === "Extended")!;
  await signIn(page);
  await page.goto(`/movie/${movie.id}`);

  const edition = menu(page).getByRole("menuitemradio", { name: /^(Standard|Extended)/ });
  await more(page).click();
  await expect(edition.first()).toHaveText(/^Standard/);
  await expect(edition.first()).toHaveAttribute("aria-checked", "true");
  // A pick keeps the menu open, so Add to playlist follows in it.
  await edition.nth(1).click();
  await expect(edition.nth(1)).toHaveAttribute("aria-checked", "true");
  await expect(edition.first()).toHaveAttribute("aria-checked", "false");

  await menu(page).getByRole("menuitem", { name: "Add to playlist" }).click();
  await fillAdd(page, "Cuts");
  const start = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith("/playback/sessions"),
  );
  await page.getByRole("link", { name: "Play", exact: true }).click();
  expect((await start).postDataJSON().editionId).toBe(extended.id);
  const list = await playlistOf(request, headers, "Cuts", "movies");
  try {
    await page.evaluate((id) => {
      history.pushState(null, "", `/playlist/${id}`);
      dispatchEvent(new PopStateEvent("popstate"));
    }, list.id);
    await expect(
      page.getByRole("main").getByRole("button", { name: /^1 Paper Lanterns · Extended/ }),
    ).toBeVisible();
  } finally {
    await list.remove();
  }
});

test("an adult stars a movie, and the star holds after a reload", async ({ page, request }) => {
  const headers = await seed(request);
  const me = await profile(request, headers);
  const [movie] = await movies(request, headers);
  const favorite = `${api}/profiles/${me}/favorites/${movie.id}`;
  await request.delete(favorite, { headers });
  await signIn(page);
  await page.goto(`/movie/${movie.id}`);
  const star = page.getByRole("button", { name: "Favorite" });
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await expect(star).toBeEnabled();
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await request.get(favorite, { headers })).status()).toBe(200);
  await page.reload();
  await expect(page.getByRole("button", { name: "Favorite" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect((await request.delete(favorite, { headers })).status()).toBe(204);
});

test("an adult marks a movie for an audience from its More, then uses its rating", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const all = await movies(request, headers);
  const audienceOf = async (id: string) =>
    (await (await request.get(`${api}/items/${id}`, { headers })).json()).audience;
  await signIn(page);
  try {
    await request.put(`${api}/items/${all[0].id}/audience`, {
      headers,
      data: { audience: "kids" },
    });
    await page.goto(`/movie/${all[0].id}`);
    await more(page).click();
    await expect(menu(page).getByRole("menuitemradio", { name: "Kids" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await menu(page).getByRole("menuitemradio", { name: "Everyone" }).click();
    await expect.poll(() => audienceOf(all[0].id)).toBe("everyone");
    await more(page).click();
    await expect(menu(page).getByRole("menuitemradio", { name: "Everyone" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await menu(page).getByRole("menuitemradio", { name: "By rating" }).click();
    await expect.poll(() => audienceOf(all[0].id)).toBeUndefined();
    await more(page).click();
    await expect(menu(page).getByRole("menuitemradio", { name: "By rating" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  } finally {
    for (const m of all) await request.delete(`${api}/items/${m.id}/audience`, { headers });
  }
});

test("an episode's Next opens the next episode in place of it, so Back returns to the season", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  await seedTV(request, headers);
  const show = (await (await request.get(`${api}/items?kind=show`, { headers })).json()).items.find(
    (s: { parsedTitle: string }) => s.parsedTitle === "Signal Hour",
  );
  await signIn(page);
  await page.goto(`/show/${show.id}`);
  await page
    .getByRole("region", { name: "Seasons" })
    .getByRole("link", { name: /Season 1/ })
    .click();
  await expect(page).toHaveURL(/\/season\//);
  // An earlier spec may have watched it, which changes the mark its name starts with.
  await page.getByRole("region", { name: "Episodes" }).getByRole("link").first().click();
  await expect(page.getByRole("heading", { name: /^1\. / })).toBeVisible();
  const next = page.getByRole("region", { name: "Next episode" });
  const previous = page.getByRole("region", { name: "Previous episode" });
  await expect(next.getByRole("heading", { name: "Next episode" })).toBeVisible();
  await expect(next.locator("b")).not.toHaveText(/^\d+\. /);
  await expect(previous).toHaveCount(0);
  await next.getByRole("link").click();
  await expect(page.getByRole("heading", { name: /^2\. / })).toBeVisible();
  await expect(previous.getByRole("link")).toHaveCount(1);
  await expect(next).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/season\//);
});

test("a show's Shuffle plays each episode once from its start, never asking the server what follows", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  await seedTV(request, headers);
  const me = await profile(request, headers);
  const states = `${api}/profiles/${me}/watch-state`;
  const items = (await (await request.get(`${api}/items?kind=episode`, { headers })).json()).items;
  const show = (await (await request.get(`${api}/items?kind=show`, { headers })).json()).items.find(
    (s: { parsedTitle: string }) => s.parsedTitle === "Signal Hour",
  );
  // Half-watched, each would resume at 20 s.
  for (const e of items)
    await request.put(`${states}/${e.id}`, {
      headers,
      data: { positionMs: 20_000, watched: false },
    });
  const asked: string[] = [];
  const starts: { itemId: string; positionMs?: number }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/up-next/")) asked.push(r.url());
    if (r.method() === "POST" && r.url().endsWith("/playback/sessions"))
      starts.push(r.postDataJSON());
  });
  try {
    await signIn(page);
    await page.goto(`/show/${show.id}`);
    await page.getByRole("button", { name: "Shuffle" }).click();
    await expect(page).toHaveURL(/\?pos=0&shuffle=0$/);
    await expect(page.locator("video")).toBeVisible();
    await page.mouse.move(400, 300);
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(page).toHaveURL(/\?pos=0&shuffle=1$/);
    await expect.poll(() => starts.length).toBe(2);
    await expect(page.locator("video")).toBeVisible();
    await page.mouse.move(400, 300);
    await expect(page.getByRole("button", { name: "Back", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Next", exact: true })).toHaveCount(0);
    expect(starts.map((s) => s.positionMs)).toEqual([0, 0]);
    expect(starts.map((s) => s.itemId).sort()).toEqual(
      items.map((e: { id: string }) => e.id).sort(),
    );
    expect(asked).toEqual([]);
  } finally {
    await leavePlayer({ page });
    for (const e of items) await request.delete(`${states}/${e.id}`, { headers });
  }
});

test("a movies playlist is built from two movies' More menus", async ({ page, request }) => {
  const headers = await seed(request);
  const all = await movies(request, headers);
  const toy = all.find((m) => m.parsedTitle === "Toy Story")!;
  const h264 = all.find((m) => /h264-high41/.test(m.parsedTitle))!;
  await signIn(page);
  await page.goto(`/movie/${toy.id}`);
  await addToList(page, "Double feature");
  await page.goto(`/movie/${h264.id}`);
  await addToList(page, "Double feature");
  const list = await playlistOf(request, headers, "Double feature", "movies");
  try {
    await page.goto(`/playlist/${list.id}`);
    await expect(page.getByRole("region", { name: "Entries" }).locator(".qrow")).toHaveCount(2);
  } finally {
    await list.remove();
  }
});

test("a tv playlist holds a show as one row", async ({ page, request }) => {
  const headers = await seed(request);
  await seedTV(request, headers);
  const show = (await (await request.get(`${api}/items?kind=show`, { headers })).json()).items.find(
    (s: { parsedTitle: string }) => s.parsedTitle === "Signal Hour",
  );
  await signIn(page);
  await page.goto(`/show/${show.id}`);
  await addToList(page, "Binge");
  const list = await playlistOf(request, headers, "Binge", "tv");
  try {
    await page.goto(`/playlist/${list.id}`);
    const entries = page.getByRole("region", { name: "Entries" });
    await expect(entries.locator(".qrow")).toHaveCount(1);
    await expect(entries).toContainText("Signal Hour");
  } finally {
    await list.remove();
  }
});

test("a person's page lists the titles they appear in", async ({ page, request }) => {
  const headers = await seed(request);
  const [movie] = await movies(request, headers);
  // The fixtures carry no TMDB credits, so a credit is made for this title.
  // Credits show only while the metadata settings use remote data.
  const settings = await (await request.get(`${api}/settings`, { headers })).json();
  const metadata = (data: object) =>
    request.put(`${api}/settings`, { headers, data: { serverName: settings.serverName, ...data } });
  expect(
    (await metadata({ metadataSource: "local", metadataMode: "preferred" })).ok(),
  ).toBeTruthy();
  const made = await request.post(`${api}/people`, { headers, data: { name: "Ada Fixture" } });
  expect(made.ok()).toBeTruthy();
  const person = await made.json();
  try {
    const credited = await request.put(`${api}/items/${movie.id}/credits`, {
      headers,
      data: { cast: [{ personId: person.id, character: "Herself" }], crew: [] },
    });
    expect(credited.ok()).toBeTruthy();
    await signIn(page);
    await page.goto(`/movie/${movie.id}`);
    const cast = page.getByRole("region", { name: "Cast" });
    await expect(cast.getByText("Herself")).toBeVisible();
    await cast.getByRole("link", { name: /Ada Fixture/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Ada Fixture" })).toBeVisible();
    await expect(page.getByText("1 title", { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Titles" }).getByRole("link")).toHaveAttribute(
      "href",
      `/movie/${movie.id}`,
    );
  } finally {
    await request.put(`${api}/items/${movie.id}/credits`, {
      headers,
      data: { cast: [], crew: [] },
    });
    await request.delete(`${api}/people/${person.id}`, { headers });
    await metadata({
      metadataSource: settings.metadataSource ?? "local",
      metadataMode: settings.metadataMode ?? "only",
    });
  }
});
