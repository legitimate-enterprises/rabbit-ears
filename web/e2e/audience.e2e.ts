import { expect, test } from "@playwright/test";
import { cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { api, fixtures, scanSoon, seed, signIn } from "./support";

test("an adult marks movies for an audience from the selection bar and a movie's More, then uses its rating", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const movies = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const audienceOf = async (id: string) =>
    (await (await request.get(`${api}/items/${id}`, { headers })).json()).audience;
  await signIn(page);
  try {
    await page
      .getByRole("navigation", { name: "Library" })
      .getByRole("link", { name: "Movies" })
      .click();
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

    await page.evaluate((id) => (location.hash = `#/movie/${id}`), ids[0]);
    await page.getByRole("button", { name: "More" }).click();
    const more = page.getByRole("menu", { name: "More" });
    const openFor = () => more.getByRole("menuitem", { name: /^For:/ }).click();
    await openFor();
    await expect(more.getByRole("menuitemradio", { name: "Kids" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await more.getByRole("menuitemradio", { name: "Everyone" }).click();
    await expect.poll(() => audienceOf(ids[0])).toBe("everyone");
    await page.getByRole("button", { name: "More" }).click();
    await openFor();
    await expect(more.getByRole("menuitemradio", { name: "Everyone" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await more.getByRole("menuitem", { name: "Use rating" }).click();
    await expect.poll(() => audienceOf(ids[0])).toBeUndefined();
    await page.getByRole("button", { name: "More" }).click();
    await openFor();
    await expect(more.getByRole("menuitem", { name: "Use rating" })).toHaveCount(0);
  } finally {
    for (const m of movies) await request.delete(`${api}/items/${m.id}/audience`, { headers });
  }
});

// A copy, as seedTV's files are, since the Movies library already holds the fixtures' YouTube folder.
test("an adult chooses who a channel is for", async ({ page, request }) => {
  const headers = await seed(request);
  const root = join(tmpdir(), "rabbit-ears-e2e-youtube");
  cpSync(join(fixtures, "youtube", "Workbench Weekly"), join(root, "Workbench Weekly"), {
    recursive: true,
  });
  const lib = await (
    await request.post(`${api}/libraries`, { headers, data: { name: "YouTube", kind: "youtube" } })
  ).json();
  try {
    await request.post(`${api}/libraries/${lib.id}/folders`, {
      headers,
      data: { path: root },
    });
    let channelId = "";
    await expect(async () => {
      await scanSoon(request, headers, lib.id);
      const chs = (await (await request.get(`${api}/youtube/channels`, { headers })).json()).items;
      channelId = chs.find((c: { title: string }) => c.title === "Workbench Weekly")?.id;
      expect(channelId).toBeTruthy();
    }).toPass({ timeout: 80_000, intervals: [2000] });
    const audienceOf = async () =>
      (await (await request.get(`${api}/youtube/channels/${channelId}`, { headers })).json())
        .audience;

    await signIn(page);
    await page.evaluate((id) => (location.hash = `#/channel/${id}`), channelId);
    await page.getByRole("button", { name: "More" }).click();
    const more = page.getByRole("menu", { name: "More" });
    const openFor = () => more.getByRole("menuitem", { name: /^For:/ }).click();
    await openFor();
    await expect(more.getByRole("menuitemradio", { name: "Adults" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await more.getByRole("menuitemradio", { name: "Kids" }).click();
    await expect.poll(audienceOf).toBe("kids");
    await page.getByRole("button", { name: "More" }).click();
    await openFor();
    await more.getByRole("menuitemradio", { name: "Everyone" }).click();
    await expect.poll(audienceOf).toBe("everyone");
  } finally {
    await request.delete(`${api}/libraries/${lib.id}`, { headers });
  }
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
    await page
      .getByRole("navigation", { name: "Library" })
      .getByRole("link", { name: "Movies" })
      .click();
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
