import { expect, test } from "@playwright/test";
import { api, quiet, seed, signIn } from "../../../playwright/support";

test.describe.configure({ mode: "serial" });
test.beforeEach(({ page }) => page.addInitScript(quiet));

const openMovies = (page: import("@playwright/test").Page) =>
  page.getByRole("navigation", { name: "Library" }).getByRole("link", { name: "Movies" }).click();

test("a poster's checkbox starts selecting, modifier clicks pick while selecting, and tiles stay links otherwise", async ({
  page,
  request,
}) => {
  await seed(request);
  await signIn(page);
  await openMovies(page);
  const posters = page.locator(".grid a.poster");
  await expect(posters.nth(1)).toBeVisible();
  const select = page.locator("header.top").getByRole("button", { name: "Select" });
  const bar = page.getByRole("toolbar", { name: "Selection" });
  const picked = (i: number) => expect(posters.nth(i)).toHaveAttribute("aria-selected", "true");
  const unpicked = (i: number) => expect(posters.nth(i)).toHaveAttribute("aria-selected", "false");

  const tab = page.context().waitForEvent("page");
  await posters.first().click({ modifiers: ["ControlOrMeta"] });
  await (await tab).close();
  await expect(bar).toBeHidden();

  const box = page.locator(".grid .selbox").nth(1);
  await expect(box).toHaveCSS("opacity", "0");
  await posters.nth(1).hover();
  await expect(box).toHaveCSS("opacity", "1");
  await box.click();
  await expect(select).toBeHidden();
  await expect(bar).toBeVisible();
  await picked(1);

  let opened = 0;
  page.context().on("page", () => opened++);
  await posters.first().click({ modifiers: ["ControlOrMeta"] });
  await picked(0);
  await posters.nth(1).click();
  await unpicked(1);
  await posters.first().click({ modifiers: ["Shift"] });
  await picked(0);
  await picked(1);
  await expect(bar.getByRole("status")).toHaveText("2 selected");
  expect(await page.evaluate(() => getSelection()?.toString())).toBe("");
  expect(opened).toBe(0);
  expect(new URL(page.url()).pathname).toBe("/movies");

  await page.keyboard.press("Escape");
  await expect(bar).toBeHidden();
  await expect(select).toBeVisible();
});

test("an adult marks movies for an audience from the selection bar", async ({ page, request }) => {
  const headers = await seed(request);
  const movies = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const audienceOf = async (id: string) =>
    (await (await request.get(`${api}/items/${id}`, { headers })).json()).audience;
  await signIn(page);
  try {
    await openMovies(page);
    const posters = page.locator(".grid a.poster");
    await expect(posters.nth(1)).toBeVisible();
    const ids = await posters.evaluateAll((els) =>
      els.slice(0, 2).map((e) => (e as HTMLElement).dataset.id!),
    );
    await page.locator("header.top").getByRole("button", { name: "Select" }).click();
    await posters.nth(0).click();
    await posters.nth(1).click();
    const bar = page.getByRole("toolbar", { name: "Selection" });
    await bar.getByRole("button", { name: "For" }).click();
    await bar.getByRole("menuitemradio", { name: "Kids" }).click();
    await expect(bar).toBeHidden();
    for (const id of ids) await expect.poll(() => audienceOf(id)).toBe("kids");
  } finally {
    for (const m of movies) await request.delete(`${api}/items/${m.id}/audience`, { headers });
  }
});

test("the selection bar marks the picked movies watched and unwatched", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const movies = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const watchedOf = async (id: string) =>
    (await request.get(`${api}/profiles/${me.account.id}/watch-state/${id}`, { headers })).ok()
      ? (
          await (
            await request.get(`${api}/profiles/${me.account.id}/watch-state/${id}`, { headers })
          ).json()
        ).watched
      : false;
  await signIn(page);
  try {
    await openMovies(page);
    const posters = page.locator(".grid a.poster");
    await expect(posters.nth(1)).toBeVisible();
    const ids = await posters.evaluateAll((els) =>
      els.slice(0, 2).map((e) => (e as HTMLElement).dataset.id!),
    );
    const bar = page.getByRole("toolbar", { name: "Selection" });
    const mark = async (label: string) => {
      await page.locator("header.top").getByRole("button", { name: "Select" }).click();
      await page.keyboard.press("ControlOrMeta+a");
      await expect(bar.getByRole("status")).toContainText("selected");
      await bar.getByRole("button", { name: label }).click();
      await expect(bar).toBeHidden();
    };
    await mark("Mark as watched");
    for (const id of ids) await expect.poll(() => watchedOf(id)).toBe(true);
    await mark("Mark as unwatched");
    for (const id of ids) await expect.poll(() => watchedOf(id)).toBe(false);
  } finally {
    for (const m of movies)
      await request.delete(`${api}/profiles/${me.account.id}/watch-state/${m.id}`, { headers });
  }
});
