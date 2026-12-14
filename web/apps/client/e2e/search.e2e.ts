import { expect, test } from "@playwright/test";
import { api, quiet, seed, signIn } from "../../../playwright/support";

test.describe.configure({ mode: "serial" });
test.beforeEach(({ page }) => page.addInitScript(quiet));

test("search finds a fixture by title as it is typed, keeps the cursor, and opens its details", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const movies = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const toy = movies.find((m: { parsedTitle: string }) => m.parsedTitle === "Toy Story");
  await signIn(page);
  const box = page.getByRole("searchbox", { name: "Search" });
  // Results come as typing pauses, and the field keeps the cursor.
  await box.fill("toy");
  const hit = page.getByRole("region", { name: "Movies" }).getByRole("link", { name: /Toy Story/ });
  await hit.waitFor();
  await expect(box).toBeFocused();
  await expect(page).toHaveURL(/\/search\?q=toy$/);
  await hit.click();
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/movie/${toy.id}`);
});

test("a search with no match says so, and an empty one asks for a title or a name", async ({
  page,
  request,
}) => {
  await seed(request);
  await signIn(page);
  await page.goto("/search");
  await expect(page.getByText("Type a title or a name.")).toBeVisible();
  const box = page.getByRole("searchbox", { name: "Search" });
  await box.fill("zzzzqqqq");
  await expect(page.getByText("Nothing matches "zzzzqqqq".")).toBeVisible();
  await expect(page.getByRole("region")).toHaveCount(0);
});
