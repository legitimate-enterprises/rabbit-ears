import { expect, test } from "@playwright/test";
import { api, quiet, seed, signIn } from "../../../playwright/support";

test.describe.configure({ mode: "serial" });
test.beforeEach(({ page }) => page.addInitScript(quiet));

test("Home lists Recently added, and a poster opens the movie", async ({ page, request }) => {
  await seed(request);
  await signIn(page);
  const row = page.getByRole("region", { name: "Recently added" });
  await expect(row).toBeVisible();
  const poster = row.locator("a.poster").first();
  const href = await poster.getAttribute("href");
  await poster.click();
  await expect.poll(() => new URL(page.url()).pathname).toBe(href);
});

test("Home learns of a movie started elsewhere with no reload, and loses it when it is cleared", async ({
  page,
  request,
}) => {
  // A change to a title Home does not show is read at most once a minute; the clock skips the wait.
  await page.clock.install();
  const headers = await seed(request);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const movies = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const movie = movies.find((m: { parsedTitle: string }) => /h264-high41/.test(m.parsedTitle));
  const state = `${api}/profiles/${me.account.id}/watch-state/${movie.id}`;
  await request.delete(state, { headers });
  await signIn(page);
  await expect(page.getByRole("region", { name: "Recently added" })).toBeVisible();
  const resume = page.locator(".hero").getByRole("link", { name: "Resume" });
  await expect(resume).toHaveCount(0);
  try {
    // Another device's playback saves a position; this Home hears of it and reads the rows again.
    // A save made before the stream's first read is not delivered: save again until Home answers.
    let position = 6_000;
    await expect(async () => {
      const saved = await request.put(state, {
        headers,
        data: { positionMs: position++, watched: false },
      });
      expect(saved.ok()).toBeTruthy();
      await page.clock.fastForward(61_000);
      await expect(resume).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 30_000 });
    await expect(resume).toHaveAttribute("href", new RegExp(`^/play/${movie.id}`));
    await expect(page.getByRole("region", { name: "Recently added" })).toBeVisible();

    await request.delete(state, { headers });
    await expect(async () => {
      await page.clock.fastForward(61_000);
      await expect(resume).toHaveCount(0, { timeout: 3_000 });
    }).toPass({ timeout: 20_000 });
  } finally {
    await request.delete(state, { headers });
  }
});

test("Home leaves out a row the profile turned off", async ({ page, request }) => {
  const headers = await seed(request);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const prefs = `${api}/profiles/${me.account.id}/preferences`;
  const rows = (recentlyAdded: boolean) => ({
    homeRows: [
      { kind: "next_up", enabled: true },
      { kind: "recently_added", enabled: recentlyAdded },
      { kind: "on_now", enabled: true },
      { kind: "occasion", enabled: true },
      { kind: "new_videos", enabled: true },
    ],
  });
  try {
    expect((await request.put(prefs, { headers, data: rows(false) })).ok()).toBeTruthy();
    await signIn(page);
    await expect(page.locator("main .page, main").first()).toBeVisible();
    const home = page.waitForResponse((r) => r.url().includes("/home?"));
    await page.goto("/");
    await home;
    await expect(page.getByRole("region", { name: "Recently added" })).toHaveCount(0);
  } finally {
    await request.put(prefs, { headers, data: { homeRows: [] } });
  }
});
