import { expect, test, type APIRequestContext } from "@playwright/test";
import { api, quiet, seed, seedMusic, seedTV, signIn } from "../../../playwright/support";

test.describe.configure({ mode: "serial" });
test.beforeEach(({ page }) => page.addInitScript(quiet));

type Headers = { Authorization: string };

/** Makes a playlist holding the items, through the API; the pages that add to one are others'. */
async function makeList(
  request: APIRequestContext,
  headers: Headers,
  name: string,
  kind: string,
  itemIds: string[],
) {
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const base = `${api}/profiles/${me.account.id}/playlists`;
  const all = await (await request.get(base, { headers })).json();
  for (const p of all.items.filter((x: { name: string }) => x.name === name))
    await request.delete(`${base}/${p.id}`, { headers });
  const made = await request.post(base, { headers, data: { name, kind } });
  expect(made.ok()).toBeTruthy();
  const list = await made.json();
  for (const itemId of itemIds) {
    const r = await request.post(`${base}/${list.id}/entries`, { headers, data: { itemId } });
    expect(r.ok()).toBeTruthy();
  }
  return { id: list.id as string, remove: () => request.delete(`${base}/${list.id}`, { headers }) };
}

const playHref = /^\/play\/[0-9a-f-]{36}\?playlist=[0-9a-f-]{36}&n=0$/;

test("a music playlist lists its songs, removes one and is deleted", async ({ page, request }) => {
  const headers = await seed(request);
  await seedMusic(request, headers);
  const songs = (await (await request.get(`${api}/music/songs`, { headers })).json()).items;
  const list = await makeList(request, headers, "Road trip", "music", [songs[0].id]);
  try {
    await signIn(page);
    await page.goto(`/playlist/${list.id}`);
    await expect(page.getByRole("heading", { name: "Road trip" })).toBeVisible();
    const entries = page.getByRole("region", { name: "Entries" });
    await expect(entries.locator(".qrow")).toHaveCount(1);
    await expect(entries).toContainText(songs[0].title);
    await expect(page.getByRole("link", { name: "Playlists" })).toHaveAttribute(
      "href",
      "/music?view=playlists",
    );

    await entries.getByRole("button", { name: `Remove ${songs[0].title}` }).click();
    await expect(entries).toContainText("Nothing here yet.");
    await page.locator(".actions").getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
    await expect(page).toHaveURL(/\/music\?view=playlists$/);
    const me = await (await request.get(`${api}/me`, { headers })).json();
    const left = await (
      await request.get(`${api}/profiles/${me.account.id}/playlists?kind=music`, { headers })
    ).json();
    expect(left.items.filter((p: { name: string }) => p.name === "Road trip")).toHaveLength(0);
  } finally {
    await list.remove();
  }
});

test("a movies playlist holds its movies in order and plays from its first", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const movies = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const list = await makeList(
    request,
    headers,
    "Double feature",
    "movies",
    movies.slice(0, 2).map((m: { id: string }) => m.id),
  );
  try {
    await signIn(page);
    await page.goto(`/playlist/${list.id}`);
    await expect(page.getByRole("heading", { name: "Double feature" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Entries" }).locator(".qrow")).toHaveCount(2);
    const play = page.getByRole("main").getByRole("link", { name: "Play", exact: true });
    expect(await play.getAttribute("href")).toMatch(playHref);
  } finally {
    await list.remove();
  }
});

test("a tv playlist holds a show as one row", async ({ page, request }) => {
  const headers = await seed(request);
  await seedTV(request, headers);
  const shows = (await (await request.get(`${api}/items?kind=show`, { headers })).json()).items;
  const show = shows.find(
    (s: { metadata?: { title?: string }; parsedTitle: string }) =>
      (s.metadata?.title || s.parsedTitle) === "Signal Hour",
  );
  const list = await makeList(request, headers, "Binge", "tv", [show.id]);
  try {
    await signIn(page);
    await page.goto(`/playlist/${list.id}`);
    const entries = page.getByRole("region", { name: "Entries" });
    await expect(entries.locator(".qrow")).toHaveCount(1);
    await expect(entries).toContainText("Signal Hour");
    const play = page.getByRole("main").getByRole("link", { name: "Play", exact: true });
    expect(await play.getAttribute("href")).toMatch(playHref);
  } finally {
    await list.remove();
  }
});
