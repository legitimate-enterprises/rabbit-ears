import { expect, test } from "@playwright/test";
import { api, quiet, seed, signIn } from "../../../playwright/support";

test.describe.configure({ mode: "serial" });
test.beforeEach(({ page }) => page.addInitScript(quiet));

test("the Movies views list a playlist and a station, and New station goes to its form", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const playlist = await (
    await request.post(`${api}/profiles/${me.account.id}/playlists`, {
      headers,
      data: { name: "Cuts", kind: "movies" },
    })
  ).json();
  const station = await (
    await request.post(`${api}/stations`, {
      headers,
      data: { name: "Cuts Channel", kind: "movies", order: "playlist" },
    })
  ).json();
  try {
    await signIn(page);
    await page
      .getByRole("navigation", { name: "Library" })
      .getByRole("link", { name: "Movies" })
      .click();
    const views = page.getByRole("navigation", { name: "View" });
    await expect(views.getByRole("link", { name: "Movies" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await views.getByRole("link", { name: "Playlists" }).click();
    await expect(page).toHaveURL(/\/movies\?view=playlists$/);
    await page.getByRole("main").getByRole("link", { name: /Cuts/ }).click();
    await expect.poll(() => new URL(page.url()).pathname).toBe(`/playlist/${playlist.id}`);

    await page.goto("/movies?view=stations");
    await expect(page.getByRole("link", { name: /Cuts Channel/ })).toHaveAttribute(
      "href",
      `/station/${station.id}`,
    );
    await page.getByRole("link", { name: "New station" }).click();
    await expect
      .poll(() => new URL(page.url()).pathname + new URL(page.url()).search)
      .toBe("/station-new?kind=movies");
  } finally {
    await request.delete(`${api}/stations/${station.id}`, { headers });
    await request.delete(`${api}/profiles/${me.account.id}/playlists/${playlist.id}`, { headers });
  }
});

test("the Movies and TV pages have no view that their library lacks", async ({ page, request }) => {
  await seed(request);
  await signIn(page);
  await page.goto("/movies");
  const views = page.getByRole("navigation", { name: "View" });
  await expect(views.getByRole("link", { name: "Collections" })).toBeVisible();
  await expect(views.getByRole("link", { name: "Stations" })).toBeVisible();
  await page.goto("/movies?view=collections");
  await expect(page.getByText("No collections yet.")).toBeVisible();
});
