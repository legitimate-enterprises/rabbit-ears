import { expect, test } from "@playwright/test";
import { api, quiet, seed, signIn } from "../../../playwright/support";

test.beforeEach(({ page }) => page.addInitScript(quiet));

// A 1x1 red PNG.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64",
);

test("a playlist's owner uploads its image, sees it, and removes it", async ({ page, request }) => {
  const headers = await seed(request);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const made = await request.post(`${api}/profiles/${me.account.id}/playlists`, {
    headers,
    data: { name: "Covers", kind: "movies" },
  });
  expect(made.ok()).toBeTruthy();
  const list = await made.json();
  try {
    await signIn(page);
    await page.goto(`/playlist/${list.id}`);
    await expect(page.getByRole("heading", { name: "Covers" })).toBeVisible();
    await page.getByRole("button", { name: "More" }).click();
    await expect(page.getByRole("menuitem", { name: "Remove image" })).toHaveCount(0);

    await page.getByRole("menuitem", { name: "Set image" }).click();
    const dlg = page.getByRole("dialog", { name: "Set image" });
    await expect(dlg.getByText("Nothing in it has artwork to pick.")).toBeVisible();
    const shown = page.waitForResponse(
      (r) =>
        /\/playlists\/[0-9a-f-]{36}\/image\?v=[0-9a-f-]{36}$/.test(r.url()) && r.status() === 200,
    );
    await dlg.getByLabel("Upload a file").setInputFiles({
      name: "red.png",
      mimeType: "image/png",
      buffer: png,
    });
    await expect(dlg).toBeHidden();
    const image = await shown;
    expect(image.headers()["content-type"]).toBe("image/jpeg");
    // A native <img>, which sends no header: the media cookie stood in for the token.
    expect(image.request().headers()["authorization"]).toBeUndefined();
    const img = page.locator(".detail img.artimg");
    await expect(img).toHaveAttribute("src", image.url());
    await expect
      .poll(() => img.evaluate((e: HTMLImageElement) => e.naturalWidth))
      .toBeGreaterThan(0);

    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Remove image" }).click();
    await page.getByRole("button", { name: "More" }).click();
    await expect(page.getByRole("menuitem", { name: "Remove image" })).toHaveCount(0);
    const after = await (
      await request.get(`${api}/profiles/${me.account.id}/playlists/${list.id}`, { headers })
    ).json();
    expect(after.imageUrl).toBeUndefined();
  } finally {
    await request.delete(`${api}/profiles/${me.account.id}/playlists/${list.id}`, { headers });
  }
});

test("signing in has the server set the media cookie for the API's images, signing out clears it", async ({
  page,
  request,
}) => {
  await seed(request);
  await signIn(page);
  await expect(page.locator("button.profile")).toBeVisible();
  const cookies = async (prefix: string) =>
    (await page.context().cookies()).filter((c) => c.name.startsWith(prefix));
  const set = await cookies("rabbit-ears-media");
  expect(set.map((c) => c.path).sort()).toEqual([
    "/api/v2/accounts",
    "/api/v2/artwork",
    "/api/v2/profiles",
    "/api/v2/stations",
  ]);
  for (const c of set) expect([c.sameSite, c.httpOnly, c.secure]).toEqual(["Strict", true, false]);
  // No cookie holds the device token.
  expect(await cookies("rabbit-ears-device")).toEqual([]);
  await page.locator("button.profile").click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByLabel("Email")).toBeVisible();
  expect(await cookies("rabbit-ears-media")).toEqual([]);
});
