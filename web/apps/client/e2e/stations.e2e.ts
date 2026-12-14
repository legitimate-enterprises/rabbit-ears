import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { api, quiet, seed, seedMusic, signIn } from "../../../playwright/support";

test.describe.configure({ mode: "serial" });
test.beforeEach(({ page }) => page.addInitScript(quiet));

const made: string[] = [];

// Stations go with the playlists they own, so later specs see a Home without an On now row.
test.afterEach(async ({ request }) => {
  const headers = await seed(request);
  for (const id of made.splice(0)) await request.delete(`${api}/stations/${id}`, { headers });
});

/** Fills a station's playlist and schedules it over the API, as Add to station and Reschedule now would. */
async function fill(
  request: APIRequestContext,
  headers: { Authorization: string },
  stationId: string,
  itemId: string,
) {
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const st = await (await request.get(`${api}/stations/${stationId}`, { headers })).json();
  const entries = `${api}/profiles/${me.account.id}/playlists/${st.playlistId}/entries`;
  expect((await request.post(entries, { headers, data: { itemId } })).ok()).toBeTruthy();
  expect(
    (await request.post(`${api}/stations/${stationId}/reschedule`, { headers })).ok(),
  ).toBeTruthy();
}

test("an adult makes a station, sees its schedule, edits, reschedules and deletes it", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const movies = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const toy = movies.find((m: { parsedTitle: string }) => m.parsedTitle === "Toy Story");
  await signIn(page);
  await expect(page.getByRole("navigation", { name: "Library" })).toBeVisible();

  await page.goto("/station-new?kind=movies");
  await expect(page.getByRole("heading", { name: "New station" })).toBeVisible();
  await expect(page.getByLabel("Timing")).toHaveValue("hour");
  await page.getByLabel("Name").fill("The Big Screen");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "The Big Screen" })).toBeVisible();
  const stationId = /\/station\/([^/?]+)/.exec(page.url())![1];
  made.push(stationId);
  await expect(page.getByText("Movies station")).toBeVisible();
  await expect(page.getByRole("link", { name: "Tune in" })).toHaveAttribute(
    "href",
    `/tune/${stationId}`,
  );

  await fill(request, headers, stationId, toy.id);
  await page.reload();
  const today = page.getByRole("region", { name: "Today" });
  await expect(today.getByRole("listitem").filter({ hasText: "Toy Story" }).first()).toBeVisible();

  // It is listed on Stations, under its kind.
  await page.goto("/stations");
  await expect(
    page.getByRole("region", { name: "Movies" }).getByRole("link", { name: /The Big Screen/ }),
  ).toBeVisible();

  // Editing it asks whether the new schedule starts now.
  await page.goto(`/station-edit/${stationId}`);
  await page.getByLabel("Name").fill("The Bigger Screen");
  await page.getByRole("button", { name: "Save" }).click();
  const ask = page.getByRole("dialog", { name: "Reschedule now?" });
  await expect(ask).toBeVisible();
  const rescheduled = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith(`/stations/${stationId}/reschedule`),
  );
  await ask.getByRole("button", { name: "Now" }).click();
  expect((await rescheduled).ok()).toBeTruthy();
  await expect(page.getByRole("heading", { level: 1, name: "The Bigger Screen" })).toBeVisible();

  // Deleting it asks first and leaves for the kind's Stations view.
  await page.goto(`/station-edit/${stationId}`);
  await page.getByRole("button", { name: "Delete station" }).click();
  await page
    .getByRole("dialog", { name: "Delete The Bigger Screen?" })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(page).toHaveURL(/\/movies\?view=stations$/);
  await expect(page.getByRole("link", { name: /The Bigger Screen/ })).toHaveCount(0);
  made.length = 0;
});

/** Makes a station in the editor, then fills and schedules it over the API. */
async function makeStation(
  page: Page,
  request: APIRequestContext,
  headers: { Authorization: string },
  kind: string,
  itemId: string,
  name: string,
) {
  await expect(page.getByRole("navigation", { name: "Library" })).toBeVisible();
  await page.goto(`/station-new?kind=${kind}`);
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  const id = /\/station\/([^/?]+)/.exec(page.url())![1];
  made.push(id);
  await fill(request, headers, id, itemId);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  return id;
}

test("a music station is on now and tunes in live, with no pause or seek", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  await seedMusic(request, headers);
  const albums = (await (await request.get(`${api}/music/albums`, { headers })).json()).items;
  const album = albums.find((a: { title: string }) => a.title === "First Light");
  await signIn(page);
  const stationId = await makeStation(page, request, headers, "music", album.id, "Kitchen Radio");

  // A music station plays songs back to back from the moment it is made.
  await page.goto("/");
  const onNow = page.getByRole("region", { name: "On now" });
  await expect(onNow.getByRole("link", { name: /Kitchen Radio/ })).toBeVisible();

  // Its On now tile tunes in at once rather than opening the station.
  const tuned = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith(`/stations/${stationId}/playback`),
  );
  await onNow.getByRole("link", { name: /Kitchen Radio/ }).click();
  expect((await tuned).postDataJSON()).toHaveProperty("snapshot");

  const mini = page.getByRole("region", { name: "Music player" });
  await expect(mini).toContainText("Kitchen Radio");
  await expect(mini.getByRole("button", { name: "Stop" })).toBeVisible();
  for (const gone of ["Pause", "Play", "Previous", "Next"])
    await expect(mini.getByRole("button", { name: gone, exact: true })).toHaveCount(0);
  await expect(mini.getByRole("slider", { name: "Seek" })).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Now playing" }).getByRole("button", { name: "Stop" }),
  ).toBeVisible();

  // Each fixture song is 3 s: when one ends the station is asked again for the next.
  await page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith(`/stations/${stationId}/playback`),
    { timeout: 15_000 },
  );

  const ended = page.waitForResponse(
    (r) => r.request().method() === "DELETE" && r.url().includes("/playback/sessions/"),
  );
  await mini.getByRole("button", { name: "Stop" }).click();
  await ended;
});

test("a music station's page lists its day from now, a page at a time", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  await seedMusic(request, headers);
  const albums = (await (await request.get(`${api}/music/albums`, { headers })).json()).items;
  const album = albums.find((a: { title: string }) => a.title === "First Light");
  await signIn(page);
  // Two programs a page; the day of 3 s songs holds many more.
  const asked: URL[] = [];
  await page.route(/\/stations\/[^/]+\/schedule\?/, (route) => {
    const u = new URL(route.request().url());
    u.searchParams.set("limit", "2");
    asked.push(u);
    return route.continue({ url: u.toString() });
  });
  const opened = Date.now();
  // Each schedule answer by its since and offset; one the page left behind has no body.
  type Day = { items: { startsAt: string; endsAt: string }[] } | undefined;
  const answers = new Map<string, Promise<Day>>();
  const key = (u: URL) => `${u.searchParams.get("since")} ${u.searchParams.get("offset")}`;
  page.on("response", (r) => {
    if (/\/schedule\?/.test(r.url()))
      answers.set(
        key(new URL(r.url())),
        r.json().catch(() => undefined),
      );
  });
  await makeStation(page, request, headers, "music", album.id, "Porch Radio");

  const today = page.getByRole("region", { name: "Today" });
  const rows = today.getByRole("listitem");
  await expect(rows).toHaveCount(2);
  const first = asked.at(-1)!;
  const since = Date.parse(first.searchParams.get("since")!);
  expect(since).toBeGreaterThanOrEqual(opened - 1000);
  // From now: the song on then leads.
  await expect.poll(() => answers.has(key(first))).toBe(true);
  const lead = (await answers.get(key(first)))!.items[0];
  expect(Date.parse(lead.startsAt)).toBeLessThanOrEqual(since);
  expect(Date.parse(lead.endsAt)).toBeGreaterThan(since);
  await today.getByRole("button", { name: "Show more" }).click();
  await expect(rows).toHaveCount(4);
  expect(asked.at(-1)!.searchParams.get("offset")).toBe("2");
  expect(asked.at(-1)!.searchParams.get("since")).toBe(first.searchParams.get("since"));
});

test("a movie station plays as one live stream, its ident up to the next program", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const movies = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const toy = movies.find((m: { parsedTitle: string }) => m.parsedTitle === "Toy Story");
  await signIn(page);
  const stationId = await makeStation(page, request, headers, "movies", toy.id, "The Big Screen");
  await expect(page.getByText(/Movies station/)).toBeVisible();

  const tuned = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith(`/stations/${stationId}/playback`),
  );
  const playlist = page.waitForResponse(
    (r) => /\/channels\/[^/]+\/live\.m3u8$/.test(r.url()) && r.ok(),
  );
  // An ident's segments are under i…, a program's under p….
  const segment = page.waitForResponse(
    (r) => /\/channels\/[^/]+\/[ip][^/]+\/\d+\.m4s$/.test(r.url()) && r.ok(),
    { timeout: 60_000 },
  );
  await page.getByRole("link", { name: "Tune in" }).click();
  await expect(page).toHaveURL(new RegExp(`/tune/${stationId}$`));
  expect((await tuned).postDataJSON()).toMatchObject({ live: true });
  await playlist;
  await segment;
  // Off the hour the stream is the station's ident; on it, the movie. The line fades with the
  // controls, so the pointer brings it back.
  await page.mouse.move(400, 300);
  await expect(page.getByText(/^(Next up at .+|On now): Toy Story/)).toBeVisible();
  const video = page.locator("video");
  const time = () => video.evaluate((v: HTMLVideoElement) => v.currentTime);
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 60_000 })
    .toBeGreaterThan(0);
  const began = await time();
  await expect.poll(time, { timeout: 30_000 }).toBeGreaterThan(began + 3);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Pause" })).toHaveCount(0);
  await expect(page.getByRole("slider", { name: "Seek" })).toHaveCount(0);
});
