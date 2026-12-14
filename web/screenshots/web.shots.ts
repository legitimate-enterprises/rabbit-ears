import { expect, test, type APIRequestContext } from "@playwright/test";
import { api, go, requireEnv, session, shoot } from "./support";

const env = requireEnv([
  "SCREENSHOTS_EMAIL",
  "SCREENSHOTS_PASSWORD",
  "SCREENSHOTS_GUEST_EMAIL",
  "SCREENSHOTS_GUEST_PASSWORD",
]);
/** Where the player and Continue watching stand on Sprite Fright: 2:48. */
const POSITION_MS = 168_000;

type Headers = { Authorization: string };
const json = async (request: APIRequestContext, path: string, headers: Headers) => {
  const r = await request.get(`${api}${path}`, { headers });
  expect(r.ok(), path).toBeTruthy();
  return r.json();
};

/** Sprite Fright, found by title, with its default edition. */
async function spriteFright(request: APIRequestContext, headers: Headers) {
  const { items } = await json(request, "/items?kind=movie&q=Sprite%20Fright", headers);
  const item = items.find(
    (i: { metadata?: { title?: string } }) => i.metadata?.title === "Sprite Fright",
  );
  expect(item, "Sprite Fright on the demo").toBeTruthy();
  const full = await json(request, `/items/${item.id}`, headers);
  const edition = full.editions.find((e: { isDefault: boolean }) => e.isDefault);
  return { id: item.id as string, editionId: edition.id as string };
}

async function setPosition(
  request: APIRequestContext,
  headers: Headers,
  profileId: string,
  movie: { id: string; editionId: string },
) {
  const r = await request.put(`${api}/profiles/${profileId}/watch-state/${movie.id}`, {
    headers,
    data: { watched: false, positionMs: POSITION_MS, editionId: movie.editionId },
  });
  expect(r.ok(), "set Sprite Fright's position").toBeTruthy();
}

/** "#3C4170" as CSS reads it back. */
const rgb = (hex: string) =>
  `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;

/** What a run changed on the demo, put back after it however it ends. */
const undo: (() => Promise<unknown>)[] = [];
test.afterEach(async () => {
  for (const f of undo.reverse()) await f().catch((e) => console.error(e));
  undo.length = 0;
});

test("the web client's store screenshots", async ({ page, request }) => {
  const maya = await session(request, env.SCREENSHOTS_EMAIL, env.SCREENSHOTS_PASSWORD);
  const headers = maya.headers;
  const guest = await session(request, env.SCREENSHOTS_GUEST_EMAIL, env.SCREENSHOTS_GUEST_PASSWORD);
  await page.addInitScript((t) => localStorage.setItem("rabbit-ears.admin.token", t), maya.token);
  // The kept device may be acting as a profile; locked, it opens on Who's watching. Opened at /,
  // a device that remembers its profile would pick that profile at once.
  expect((await request.post(`${api}/me/lock`, { headers })).status(), "lock").toBe(204);
  await page.goto("/who");
  await expect(page.getByRole("heading", { name: "Who's watching?" })).toBeVisible();
  for (const name of ["Maya", "Theo", "Ivy", "Leo"])
    await expect(page.getByRole("link", { name, exact: true })).toBeVisible();
  await shoot(page, "web", "05-whos-watching");
  await page.getByRole("link", { name: "Maya", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Who's watching?" })).toBeHidden();
  // Until a profile is picked, the device may read nothing.
  const me = await json(request, "/me", headers);
  const mayaId = me.account.id as string;
  const movie = await spriteFright(request, headers);
  undo.push(() => setPosition(request, headers, mayaId, movie));

  // Other clients play Sprite Fright as Maya too, so its position is set right before each shot.
  await setPosition(request, headers, mayaId, movie);
  await page.goto("/");
  const hero = page.getByRole("region", { name: "Pick up where you left off" });
  await expect(hero).toContainText("Sprite Fright");
  // Each in-progress entry names its title and the time left, not only its art.
  for (const entry of await hero.getByRole("link").filter({ hasText: /left/ }).all())
    await expect(entry).toHaveAccessibleName(/\S+ .*\d+m left/);
  // The occasion row's heading is one of its phrases, drawn at random on each load.
  await expect(page.locator('a[href^="/occasion/"]')).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Stop", exact: true }),
    "no miniplayer",
  ).toHaveCount(0);
  await shoot(page, "web", "01-home");

  await go(page, `/movie/${movie.id}`);
  await expect(page.getByRole("heading", { name: "Sprite Fright" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Resume" })).toBeVisible();
  // 1920×804 is 1080p by the server's bands, in the header as in Details.
  await expect(page.getByText("1080p", { exact: true })).toBeVisible();
  await expect(page.getByText(/^720p/)).toHaveCount(0);
  await shoot(page, "web", "02-movie-details");

  await setPosition(request, headers, mayaId, movie);
  await page.getByRole("link", { name: "Resume" }).click();
  await expect
    .poll(() => page.evaluate(() => document.querySelector("video")?.currentTime ?? 0), {
      timeout: 30_000,
    })
    .toBeGreaterThan(POSITION_MS / 1000 - 1);
  await page.mouse.move(700, 450);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.evaluate(
    (s) => (document.querySelector("video")!.currentTime = s),
    POSITION_MS / 1000,
  );
  await page.mouse.move(720, 460);
  await expect(page.getByText("2:48", { exact: true })).toBeVisible();
  await shoot(page, "web", "03-player");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await setPosition(request, headers, mayaId, movie);

  await go(page, "/stations");
  // Every movie station is on air, with its art.
  const tiles = page.getByRole("region", { name: "Movies" }).getByRole("link");
  await expect(tiles.nth(1)).toBeVisible();
  for (const tile of await tiles.all()) {
    await expect(tile).toContainText("On now");
    await expect(tile.locator("img")).toBeVisible();
  }
  await shoot(page, "web", "06-stations");

  await go(page, `/movie/${movie.id}`);
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Watch together" }).click();
  await expect(page.getByText("Watch Together · 1 here")).toBeVisible();
  const open = await json(request, `/watch-together?itemId=${movie.id}`, guest.headers);
  const together = open.items[0].id as string;
  const end = () => request.delete(`${api}/watch-together/${together}?scope=everyone`, { headers });
  undo.push(end);
  const joined = await request.post(`${api}/watch-together/${together}/join`, {
    headers: guest.headers,
  });
  expect(joined.ok(), "Theo joins").toBeTruthy();
  const lobby = page.locator(".lobby");
  await expect(lobby).toContainText("Watch Together · 2 here", { timeout: 20_000 });
  // Each member on their profile's color, as Who's watching shows it.
  for (const [name, initial] of [
    ["You", "M"],
    ["Theo", "T"],
  ]) {
    const profile = me.profiles.find((p: { name: string }) => p.name.startsWith(initial));
    const chip = lobby.locator(".ppl > span").filter({ hasText: name });
    await expect(chip.locator(".avatar")).toHaveCSS("background-color", rgb(profile.color));
  }
  await shoot(page, "web", "07-watch-together");
  await end();

  const { albums } = await json(request, "/search?q=Best%20of%202014", headers);
  const album = albums.find((a: { title: string }) => a.title === "Best of 2014");
  expect(album, "Best of 2014 on the demo").toBeTruthy();
  await go(page, `/album/${album.id}`);
  await page.getByText("Monkeys Spinning Monkeys", { exact: true }).click();
  await go(page, "/now-playing");
  await expect(page.getByRole("region", { name: "Now playing" })).toContainText(
    "Monkeys Spinning Monkeys",
  );
  const playing = page.getByRole("region", { name: "Now playing" });
  // The song plays: the miniplayer offers Pause, and its time has moved on from 0:00.
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText(/^0:0[2-9]$/)).toBeVisible({ timeout: 15_000 });
  await expect(playing).toContainText("Kevin MacLeod");
  // The music styles apply: the miniplayer is the bar along the foot of the window.
  await expect(page.getByRole("region", { name: "Music player" })).toHaveCSS("position", "fixed");
  // Shuffle, Repeat and Stop are icons alone.
  for (const name of ["Shuffle", "Repeat", "Stop"])
    for (const b of await page.getByRole("button", { name, exact: true }).all())
      await expect(b).toHaveText("");
  await shoot(page, "web", "04-now-playing");
  await page.getByRole("button", { name: "Stop", exact: true }).first().click();
});
