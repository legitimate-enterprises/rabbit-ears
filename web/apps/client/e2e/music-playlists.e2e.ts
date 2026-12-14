// Music's end of adding to a playlist and playing one. It needs the playlists feature's Add to
// playlist button and playlist page.
import { expect, test, type Page } from "@playwright/test";
import { api, quiet, seed, seedMusic, signIn } from "../../../playwright/support";

test.describe.configure({ mode: "serial" });

test.beforeEach(({ page }) => page.addInitScript(quiet));

// The playlist goes after each run, so the next browser's run makes the only one of its name.
test.afterEach(async ({ request }) => {
  const headers = await seed(request);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const base = `${api}/profiles/${me.account.id}/playlists`;
  const pls = await (await request.get(`${base}?kind=music`, { headers })).json();
  for (const p of pls.items.filter((p: { name: string }) => p.name === "Road trip"))
    await request.delete(`${base}/${p.id}`, { headers });
});

const tab = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Library" }).getByRole("link", { name, exact: true });
const mini = (page: Page) => page.getByRole("region", { name: "Music player" });

test("a song goes into a playlist from Now playing, and the playlist plays", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  await seedMusic(request, headers);
  await signIn(page);
  await tab(page, "Music").click();
  await page
    .getByRole("region", { name: "Albums" })
    .getByRole("link", { name: /First Light/ })
    .click();
  await page.getByRole("main").getByRole("button", { name: "Play", exact: true }).click();
  await expect(mini(page)).toContainText("Opening");
  await mini(page).getByRole("button", { name: "Pause" }).click();
  await expect(mini(page).getByRole("button", { name: "Play", exact: true })).toBeVisible();
  // A 3 s song may have ended before the pause took, so what is added is what stopped.
  const song = (await mini(page).locator(".np b").textContent())!;
  await mini(page).getByTitle("Now playing").click();

  const np = page.getByRole("region", { name: "Now playing" });
  await np.getByRole("button", { name: "Add to playlist" }).click();
  const add = page.getByRole("dialog", { name: "Add to playlist" });
  await add.getByLabel("New playlist").fill("Road trip");
  await add.getByRole("button", { name: "Create and add" }).click();
  await expect(np.getByRole("button", { name: "Added to Road trip" })).toBeVisible();

  await tab(page, "Music").click();
  await page
    .getByRole("navigation", { name: "View" })
    .getByRole("link", { name: "Playlists" })
    .click();
  await page.getByRole("link", { name: /Road trip/ }).click();
  await expect(page.getByRole("heading", { name: "Road trip" })).toBeVisible();
  const entries = page.getByRole("region", { name: "Entries" });
  await expect(entries).toContainText(song);
  await page.getByRole("main").getByRole("button", { name: "Play", exact: true }).click();
  await expect(mini(page)).toContainText(song);

  // Playing from a playlist stamps it, so Recently played can list it.
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const pls = await (
    await request.get(`${api}/profiles/${me.account.id}/playlists?kind=music`, { headers })
  ).json();
  const road = pls.items.find((p: { name: string }) => p.name === "Road trip");
  expect(road.itemCount).toBe(1);
  await expect
    .poll(
      async () =>
        (
          await (
            await request.get(`${api}/profiles/${me.account.id}/playlists/${road.id}`, {
              headers,
            })
          ).json()
        ).lastPlayedAt,
    )
    .toBeTruthy();
});
