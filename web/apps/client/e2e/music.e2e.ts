import { expect, test, type Page } from "@playwright/test";
import { api, quiet, seed, seedMusic, signIn, slow } from "../../../playwright/support";

test.describe.configure({ mode: "serial" });

test.beforeEach(({ page }) => page.addInitScript(quiet));

const tab = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Library" }).getByRole("link", { name, exact: true });
const mini = (page: Page) => page.getByRole("region", { name: "Music player" });

async function openAlbum(page: Page) {
  await tab(page, "Music").click();
  await page
    .getByRole("region", { name: "Albums" })
    .getByRole("link", { name: /First Light/ })
    .click();
  await expect(page.getByRole("heading", { name: "First Light" })).toBeVisible();
}

test("an adult plays an album through to its end and it is recently played", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  await seedMusic(request, headers);
  await signIn(page);
  await openAlbum(page);
  await page.getByRole("main").getByRole("button", { name: "Play", exact: true }).click();

  // Each fixture song is 3 s; the queue moves on only when one ends.
  await expect(mini(page)).toContainText("Opening");
  await expect(mini(page)).toContainText("Second Wind", { timeout: 20_000 });
  await expect(mini(page)).toContainText("Last Call", { timeout: 20_000 });
  await expect(mini(page)).toBeHidden({ timeout: 20_000 });

  const me = await (await request.get(`${api}/me`, { headers })).json();
  const recent = await (
    await request.get(`${api}/profiles/${me.account.id}/music/recently-played?kind=album`, {
      headers,
    })
  ).json();
  expect(recent.items[0]?.album?.title).toBe("First Light");
});

test("Now playing keeps the stream's details behind the art", async ({ page, request }) => {
  await page.addInitScript(slow);
  const headers = await seed(request);
  await seedMusic(request, headers);
  await signIn(page);
  await openAlbum(page);
  await page.getByRole("main").getByRole("button", { name: "Play", exact: true }).click();
  await expect(mini(page)).toContainText("Opening");
  await mini(page).getByRole("button", { name: "Pause" }).click();
  await mini(page).getByTitle("Now playing").click();
  await expect(page).toHaveURL(/\/now-playing$/);

  // The stream is not narrated; its details sit behind the art.
  const np = page.getByRole("region", { name: "Now playing" });
  await expect(np).not.toContainText("Direct play");
  await np.getByRole("button", { name: "File details" }).click();

  // The server's answer: a FLAC file the browser plays as it is.
  const details = np.getByRole("region", { name: "Audio details" });
  await expect(details.getByText("Lossless", { exact: true })).toBeVisible();
  await expect(details).toContainText("FLAC");
  await expect(details).toContainText("Direct play");
  await np.getByRole("button", { name: "File details" }).click();
  await expect(details).toBeHidden();
});

test("the queue reorders, drops a song and clears, and Stop hides the player", async ({
  page,
  request,
}) => {
  await page.addInitScript(slow);
  const headers = await seed(request);
  await seedMusic(request, headers);
  await signIn(page);
  await openAlbum(page);
  await page.getByRole("main").getByRole("button", { name: "Play", exact: true }).click();
  await expect(mini(page)).toContainText("Opening");
  await mini(page).getByRole("button", { name: "Pause" }).click();
  await mini(page).getByTitle("Now playing").click();
  const next = page.getByRole("region", { name: "Up next" }).getByRole("listitem");
  await expect(next).toHaveCount(2);
  await expect(next.first()).toContainText("Second Wind");
  await next.first().locator(".tr").press("Alt+ArrowDown");
  await expect(next.first()).toContainText("Last Call");
  // The focus follows the song to its new place.
  await expect(next.nth(1)).toContainText("Second Wind");
  await expect(next.nth(1).locator(".tr")).toBeFocused();
  await page.getByRole("button", { name: "Remove Last Call" }).click();
  await expect(next).toHaveCount(1);
  await page.getByRole("button", { name: "Clear" }).click();
  await expect(page.getByRole("region", { name: "Up next" })).toContainText("Nothing up next.");
  await mini(page).getByRole("button", { name: "Stop" }).click();
  await expect(mini(page)).toBeHidden();
  await expect(page).toHaveURL(/\/music$/);
});

test("a profile is given its built-in music playlists, which the Playlists view lists", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  await seedMusic(request, headers);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const lists = `${api}/profiles/${me.account.id}/playlists?kind=music`;
  await expect
    .poll(
      async () =>
        (await (await request.get(lists, { headers })).json()).items.find(
          (p: { name: string }) => p.name === "New to the library",
        )?.itemCount,
      { timeout: 60_000, intervals: [1000] },
    )
    .toBe(4);
  await signIn(page);
  await page.goto("/music?view=playlists");
  for (const name of ["Favorites", "Least recently played", "Most played", "Newly released"])
    await expect(page.getByRole("link", { name: new RegExp(name) })).toBeVisible();
  const tile = page.getByRole("link", { name: /New to the library/ });
  await expect(tile.getByRole("img", { name: "Smart Playlist" })).toBeVisible();
  await tile.click();
  await expect(page).toHaveURL(/\/playlist\/[0-9a-f-]+$/);
});
