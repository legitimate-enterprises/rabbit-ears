import { expect, test, type APIRequestContext } from "@playwright/test";
import { api, quiet, seed, signIn } from "../../../playwright/support";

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

// Playing needs the music engine and the video player, which other pages own; the page's seams
// carry them in. Until they are wired these cannot pass.
test.fixme("a music station is on now and tunes in live, with no pause or seek", async () => {});
test.fixme("a movie station plays as one live stream, its ident up to the next program", async () => {});
