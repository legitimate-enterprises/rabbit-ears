import { expect, test } from "@playwright/test";
import { api, quiet, seed, signIn } from "../../../playwright/support";

test.describe.configure({ mode: "serial" });
test.beforeEach(({ page }) => page.addInitScript(quiet));

const openMovies = (page: import("@playwright/test").Page) =>
  page.getByRole("navigation", { name: "Library" }).getByRole("link", { name: "Movies" }).click();

test("an adult finds a starred movie under the Movies Favorites filter", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const [movie] = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const name = movie.metadata?.title || movie.parsedTitle;
  const favorite = `${api}/profiles/${me.account.id}/favorites/${movie.id}`;
  expect((await request.put(favorite, { headers })).ok()).toBeTruthy();
  try {
    await signIn(page);
    const nav = page.getByRole("navigation", { name: "Library" });
    await expect(nav.getByRole("link", { name: "Favorites" })).toHaveCount(0);
    await openMovies(page);
    await page
      .getByRole("group", { name: "Filter" })
      .getByRole("button", { name: "Favorites" })
      .click();
    await expect(page.locator("main .grid a.poster")).toHaveCount(1);
    await expect(page.locator("main .grid a.poster")).toContainText(name);
    await expect(page).toHaveURL(/\/movies\?favorites=1$/);

    await page.goto("/favorites");
    await expect.poll(() => new URL(page.url()).pathname).toBe("/");
  } finally {
    await request.delete(favorite, { headers });
  }
});

test("the Movies control line folds by width and its menus work from the keyboard", async ({
  page,
  request,
}) => {
  await seed(request);
  await signIn(page);
  await openMovies(page);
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
  await expect(page).toHaveURL(/\/movies\?inProgress=1&sort=Title$/);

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
  await expect.poll(() => new URL(page.url()).pathname).toBe("/");
});

test("an adult filters Movies by who they are for, with Anyone listing all", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const movies = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const [kids, everyone] = movies;
  const mark = (id: string, audience: string) =>
    request.put(`${api}/items/${id}/audience`, { headers, data: { audience } });
  await mark(kids.id, "kids");
  await mark(everyone.id, "everyone");
  try {
    await signIn(page);
    await openMovies(page);
    const ids = () =>
      page
        .locator(".grid a.poster")
        .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.id));
    await expect.poll(async () => (await ids()).length).toBe(movies.length);
    const pick = page.getByRole("group", { name: "Filter" }).getByRole("button", { name: /^For/ });
    const choose = async (name: string) => {
      await pick.click();
      await page.getByRole("menu", { name: "For" }).getByRole("menuitemradio", { name }).click();
    };
    await choose("Kids");
    await expect.poll(ids).toEqual([kids.id]);
    await choose("Everyone");
    await expect.poll(ids).toEqual([everyone.id]);
    await choose("Adults");
    await expect
      .poll(async () => (await ids()).filter((i) => i === kids.id || i === everyone.id))
      .toEqual([]);
    await choose("Anyone");
    await expect.poll(async () => (await ids()).length).toBe(movies.length);
  } finally {
    for (const m of movies) await request.delete(`${api}/items/${m.id}/audience`, { headers });
  }
});

test("filters and sort survive a reload and open from an address", async ({ page, request }) => {
  await seed(request);
  await signIn(page);
  await page.goto("/movies?unwatched=1&sort=Title");
  await expect(page.getByRole("button", { name: "Unwatched" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("button", { name: /^Sort: Title/ })).toBeVisible();
  // The profile's own sort is remembered by this browser for the next visit.
  await page.getByRole("button", { name: /^Sort:/ }).click();
  await page.getByRole("menuitemradio", { name: "Released" }).click();
  await page.goto("/movies");
  await expect(page.getByRole("button", { name: /^Sort: Released/ })).toBeVisible();
});
