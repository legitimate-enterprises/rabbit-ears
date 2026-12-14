import { expect, test } from "@playwright/test";
import { api, quiet, seed, seedMusic, signIn } from "../../../playwright/support";

test.beforeEach(({ page }) => page.addInitScript(quiet));

test("a smart playlist's titles follow its rules, and editing them changes the list", async ({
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
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const base = `${api}/profiles/${me.account.id}/playlists`;
  const made = await request.post(base, { headers, data: { name: "Only one", kind: "movies" } });
  expect(made.ok()).toBeTruthy();
  const list = await made.json();
  try {
    const ruled = await request.put(`${base}/${list.id}/rules`, {
      headers,
      data: {
        match: "all",
        groups: [{ match: "all", conditions: [{ field: "title", operator: "is", text: first }] }],
        order: { descending: false },
      },
    });
    expect(ruled.ok()).toBeTruthy();
    await signIn(page);
    await page.goto(`/playlist/${list.id}`);
    const title = page.getByRole("heading", { name: "Only one" });
    await expect(title).toBeVisible();
    await expect(title.getByRole("img", { name: "Smart Playlist" })).toBeVisible();
    const entries = page.getByRole("region", { name: "Entries" });
    await expect(entries.getByRole("listitem")).toHaveCount(1);
    await expect(entries).toContainText(first);
    await expect(entries.getByRole("button", { name: /^Remove / })).toHaveCount(0);

    await page.locator(".actions").getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Edit rules…" }).click();
    const sheet = page.getByRole("dialog", { name: "Edit rules" });
    await expect(sheet.getByLabel("Value")).toHaveValue(first);
    await sheet.getByLabel("Operator").selectOption("is not");
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(sheet).toBeHidden();
    await expect(entries.getByRole("listitem")).toHaveCount(rest.length);
    await expect(entries).not.toContainText(first);
  } finally {
    await request.delete(`${base}/${list.id}`, { headers });
  }
});

test("a profile is given its built-in music playlists, ordered and cut by their rules", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  await seedMusic(request, headers);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const lists = `${api}/profiles/${me.account.id}/playlists?kind=music`;
  const built = async () =>
    (await (await request.get(lists, { headers })).json()).items.find(
      (p: { name: string }) => p.name === "New to the library",
    );
  await expect
    .poll(async () => (await built())?.itemCount, { timeout: 60_000, intervals: [1000] })
    .toBe(4);
  const { id } = await built();
  await signIn(page);
  await page.goto(`/playlist/${id}`);
  const entries = page.getByRole("region", { name: "Entries" });
  await expect(entries.getByRole("listitem")).toHaveCount(4);

  await page.locator(".actions").getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Edit rules…" }).click();
  const sheet = page.getByRole("dialog", { name: "Edit rules" });
  await expect(sheet.getByLabel("Field")).toHaveValue("added");
  await expect(sheet.getByLabel("Order by")).toHaveValue("added");
  await expect(sheet.getByLabel("Limit")).toHaveValue("100");
  await sheet.getByLabel("Limit").fill("2");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toBeHidden();
  await expect(entries.getByRole("listitem")).toHaveCount(2);

  await page.locator(".actions").getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Edit rules…" }).click();
  await expect(sheet.getByLabel("Limit")).toHaveValue("2");
  await sheet.getByLabel("Limit").fill("100");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(entries.getByRole("listitem")).toHaveCount(4);
});
