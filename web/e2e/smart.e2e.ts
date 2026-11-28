import { expect, test } from "@playwright/test";
import { api, seed, seedMusic, signIn } from "./support";

test("an adult makes a plain playlist, and a smart playlist and collection whose titles follow their rules", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const movies = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const name = (m: { metadata?: { title?: string }; parsedTitle: string }) =>
    m.metadata?.title || m.parsedTitle;
  // A title no other movie shares, as other specs' libraries hold some twice.
  const names: string[] = movies.map(name);
  const first = names.sort().find((n) => names.filter((m) => m === n).length === 1)!;
  const rest = names.filter((n) => n !== first);
  await signIn(page);
  // The pick boots the page again onto Home; a hash set before that is lost.
  await expect(page.getByRole("main").getByRole("region").first()).toBeVisible();
  await page.evaluate(() => (location.hash = "#/movies?view=playlists"));

  await expect(page.getByRole("button", { name: "New playlist" })).toBeVisible();
  await expect(page.getByRole("button", { name: "New smart playlist" })).toHaveCount(0);
  await page.getByRole("button", { name: "New playlist" }).click();
  let named = page.getByRole("dialog", { name: "New playlist" });
  await named.getByLabel("Name").fill("Plain one");
  await expect(named.getByRole("switch", { name: "Smart" })).not.toBeChecked();
  await named.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Plain one" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Smart" })).toHaveCount(0);
  const plainId = page.url().split("#/playlist/")[1];

  await page.evaluate(() => (location.hash = "#/movies?view=playlists"));
  await page.getByRole("button", { name: "New playlist" }).click();
  named = page.getByRole("dialog", { name: "New playlist" });
  await named.getByLabel("Name").fill("Only one");
  await named.getByLabel("Name").press("Tab");
  const toggle = named.getByRole("switch", { name: "Smart" });
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Space");
  await expect(toggle).toBeChecked();
  await named.getByRole("button", { name: "Create" }).click();
  let sheet = page.getByRole("dialog", { name: "New smart playlist" });
  await expect(sheet.getByLabel("Name")).toHaveCount(0);
  await sheet.getByLabel("Field").selectOption("Title");
  await sheet.getByLabel("Value").fill(first);
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "Only one" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Only one" }).getByRole("img", { name: "Smart" }),
  ).toBeVisible();
  const entries = page.getByRole("region", { name: "Entries" });
  await expect(entries.getByRole("listitem")).toHaveCount(1);
  await expect(entries).toContainText(first);
  await expect(entries.getByRole("button", { name: /^Remove / })).toHaveCount(0);

  await page.getByRole("button", { name: "Edit rules…" }).click();
  sheet = page.getByRole("dialog", { name: "Edit rules" });
  await expect(sheet.getByLabel("Value")).toHaveValue(first);
  await sheet.getByLabel("Operator").selectOption("is not");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toBeHidden();
  await expect(entries.getByRole("listitem")).toHaveCount(rest.length);
  await expect(entries).not.toContainText(first);
  const playlistId = page.url().split("#/playlist/")[1];

  await page.evaluate(() => (location.hash = "#/movies?view=collections"));
  await expect(page.getByRole("button", { name: "New smart collection" })).toHaveCount(0);
  await page.getByRole("button", { name: "New collection" }).click();
  named = page.getByRole("dialog", { name: "New collection" });
  await named.getByLabel("Name").fill("Just the one");
  await named.getByRole("switch", { name: "Smart" }).check();
  await named.getByRole("button", { name: "Create" }).click();
  sheet = page.getByRole("dialog", { name: "New smart collection" });
  await sheet.getByLabel("Value").fill(first);
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "Just the one" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Movies" }).getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Edit order" })).toHaveCount(0);

  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/view=collections/);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  for (const id of [playlistId, plainId])
    expect(
      (await request.delete(`${api}/profiles/${me.account.id}/playlists/${id}`, { headers })).ok(),
    ).toBeTruthy();
});

test("a profile is given its built-in music playlists, ordered and cut by their rules", async ({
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
  await expect(page.getByRole("main").getByRole("region").first()).toBeVisible();
  await page.evaluate(() => (location.hash = "#/music?view=playlists"));
  for (const name of ["Favorites", "Least recently played", "Most played", "Newly released"])
    await expect(page.getByRole("link", { name: new RegExp(name) })).toBeVisible();
  const tile = page.getByRole("link", { name: /New to the library/ });
  await expect(tile.getByRole("img", { name: "Smart" })).toBeVisible();
  await tile.click();
  const entries = page.getByRole("region", { name: "Entries" });
  await expect(entries.getByRole("listitem")).toHaveCount(4);

  await page.getByRole("button", { name: "Edit rules…" }).click();
  const sheet = page.getByRole("dialog", { name: "Edit rules" });
  await expect(sheet.getByLabel("Field")).toHaveValue("added");
  await expect(sheet.getByLabel("Order by")).toHaveValue("added");
  await expect(sheet.getByLabel("Limit")).toHaveValue("100");
  await sheet.getByLabel("Limit").fill("2");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toBeHidden();
  await expect(entries.getByRole("listitem")).toHaveCount(2);

  await page.getByRole("button", { name: "Edit rules…" }).click();
  await expect(sheet.getByLabel("Limit")).toHaveValue("2");
  await sheet.getByLabel("Limit").fill("100");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(entries.getByRole("listitem")).toHaveCount(4);
});
