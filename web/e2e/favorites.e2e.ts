import { expect, test } from "@playwright/test";
import { api, seed, signIn } from "./support";

test("an adult stars a movie and finds it under the Movies Favorites filter", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const [movie] = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const name = movie.metadata?.title || movie.parsedTitle;
  const favorite = `${api}/profiles/${me.account.id}/favorites/${movie.id}`;
  await request.delete(favorite, { headers });
  await signIn(page);
  await expect(page.getByRole("main").getByRole("region").first()).toBeVisible();
  await page.evaluate((id) => (location.hash = `#/movie/${id}`), movie.id);
  const star = page.getByRole("button", { name: "Favorite" });
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await expect(star).toBeEnabled();
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "true");

  const nav = page.getByRole("navigation", { name: "Library" });
  await expect(nav.getByRole("link", { name: "Favorites" })).toHaveCount(0);
  await nav.getByRole("link", { name: "Movies" }).click();
  await page
    .getByRole("group", { name: "Filter" })
    .getByRole("button", { name: "Favorites" })
    .click();
  await expect(page.locator("main .grid a.poster")).toHaveCount(1);
  await expect(page.locator("main .grid a.poster")).toContainText(name);
  await expect(page).toHaveURL(/#\/movies\?favorites=1$/);

  await page.evaluate(() => (location.hash = "#/favorites"));
  await expect(page).toHaveURL(/#\/$/);

  expect((await request.delete(favorite, { headers })).status()).toBe(204);
});

test("the Movies control line folds by width and its menus work from the keyboard", async ({
  page,
  request,
}) => {
  await seed(request);
  await signIn(page);
  await page
    .getByRole("navigation", { name: "Library" })
    .getByRole("link", { name: "Movies" })
    .click();
  const filters = page.getByRole("group", { name: "Filter" });
  const sort = page.getByRole("button", { name: /^Sort: / });
  await expect(filters.getByRole("button", { name: "In progress" })).toBeVisible();
  await expect(sort).toContainText("Sort:");
  // Sort shares the chips' row: same height, centers within 1px, inside the toolbar's edge.
  const box = async (l: typeof sort) => (await l.boundingBox())!;
  const chip = await box(filters.getByRole("button", { name: "In progress" }));
  const sorted = await box(sort);
  const bar = (await page.locator(".ctl .tb").boundingBox())!;
  expect(Math.abs(sorted.y + sorted.height / 2 - (chip.y + chip.height / 2))).toBeLessThanOrEqual(
    1,
  );
  expect(sorted.height).toBe(chip.height);
  expect(sorted.x + sorted.width).toBeLessThanOrEqual(bar.x + bar.width + 1);

  // 620px of content: the lesser filters fold into Filter, and Sort is an icon.
  await page.setViewportSize({ width: 700, height: 800 });
  await expect(filters.getByRole("button", { name: "In progress" })).toBeHidden();
  await expect(filters.getByRole("button", { name: "Unwatched" })).toBeVisible();
  await expect(sort.locator(".sv")).toBeHidden();
  const filter = page.locator(".ctl .fbtn");
  await filter.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Filter" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitemcheckbox", { name: "Unwatched" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitemcheckbox", { name: "In progress" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(filter).toHaveAccessibleName("Filter, 1 on");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(filter).toBeFocused();

  await sort.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(sort).toHaveAccessibleName("Sort: Title");
  await expect(sort).toBeFocused();
  await expect(page).toHaveURL(/#\/movies\?inProgress=1&sort=Title$/);

  // Under 600px of content every filter folds, and the bar's links fold into a section menu.
  await page.setViewportSize({ width: 500, height: 800 });
  await expect(filters).toBeHidden();
  await expect(filter).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Library" })).toBeHidden();
  await page.getByRole("button", { name: "Movies" }).click();
  await page
    .getByRole("menu", { name: "Sections" })
    .getByRole("menuitem", { name: "Home" })
    .click();
  await expect(page).toHaveURL(/#\/$/);
});
