import { expect, test, type Page } from "@playwright/test";
import { api, seedAdult, signIn } from "../../../playwright/support";
import { MOVIE, startTmdbStub } from "../../../playwright/tmdb-stub";
import { admin, open, unique } from "./profiles-support";

const card = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

test("an admin turns requests on, an adult requests a movie, and a failure shows with its reason", async ({
  browser,
  page,
  request,
}) => {
  const stub = await startTmdbStub();
  const headers = await admin(request);
  const reason = "No source had it in a playable format";
  const kid = unique("Pip");
  const kidMade = await request.post(`${api}/profiles`, {
    headers,
    data: { name: kid, birthday: "2018-04-02", filterMode: "ratings" },
  });
  expect(kidMade.ok()).toBeTruthy();
  const { serverName } = await (await request.get(`${api}/settings`, { headers })).json();
  // An admin's own requests start approved, so the one who asks is not an admin.
  const rhea = { name: "Rhea", email: "rhea-requests@example.com" };
  await seedAdult(request, headers, rhea);
  const adult = await browser.newContext();
  const kids = await browser.newContext();
  try {
    // The admin saves a TMDB key and turns requests on.
    await open(page, "settings", "Settings");
    const metadata = card(page, "Metadata sources");
    await metadata.getByLabel("TMDB API key").fill("e2e-tmdb-key");
    await metadata.getByRole("button", { name: "Save", exact: true }).click();
    await expect(metadata.getByText("Key set")).toBeVisible();
    const requests = card(page, "Requests");
    await requests.getByRole("switch", { name: "Requests", exact: true }).click();
    await expect(requests.getByText("Saved")).toBeVisible();

    // An adult finds the movie in Discover and requests it.
    const home = await adult.newPage();
    await signIn(home, { email: rhea.email, profile: rhea.name });
    await home.getByRole("button", { name: rhea.name }).click();
    await home.getByRole("menuitem", { name: "Discover" }).click();
    await home.getByRole("searchbox", { name: "Search Discover" }).fill("lantern");
    // Only a search has a Movies group; Browse names its rows.
    await home
      .getByRole("region", { name: "Movies", exact: true })
      .getByRole("link", { name: MOVIE.title })
      .click();
    await home.getByRole("button", { name: "Request" }).click();
    await expect(home.getByText("Requested", { exact: true })).toBeVisible();

    // The admin approves it.
    await page.getByRole("link", { name: "Requests", exact: true }).click();
    const row = page.getByRole("row", { name: new RegExp(MOVIE.title) });
    await expect(row.getByText("Pending")).toBeVisible();
    await row.getByRole("button", { name: "Approve" }).click();
    await expect(row.getByText("Approved")).toBeVisible();

    // The admin page cannot set a request failed, so the admin's session does.
    const list = await (await request.get(`${api}/requests`, { headers })).json();
    const asked = list.items.find((r: { tmdbId: number }) => r.tmdbId === MOVIE.id);
    const failed = await request.patch(`${api}/requests/${asked.id}`, {
      headers,
      data: { status: "failed", reason },
    });
    expect(failed.ok()).toBeTruthy();

    // The adult sees Failed and why under My requests.
    await home.getByRole("link", { name: "Discover", exact: true }).click();
    await home.getByRole("link", { name: "My requests" }).click();
    const mine = home.getByRole("listitem").filter({ hasText: MOVIE.title });
    await expect(mine.getByText("Failed")).toBeVisible();
    await expect(mine).toContainText(reason);

    // A kid has no Discover, and its address lands on Home.
    const child = await kids.newPage();
    await signIn(child, { email: rhea.email, profile: kid });
    await child.getByRole("button", { name: kid }).click();
    await expect(child.getByRole("menuitem", { name: "Preferences" })).toBeVisible();
    await expect(child.getByRole("menuitem", { name: "Discover" })).toHaveCount(0);
    await child.keyboard.press("Escape");
    await child.goto("/discover");
    await expect(child).toHaveURL(/\/$/);
  } finally {
    // Later specs expect no key and requests off.
    await request.put(`${api}/settings`, { headers, data: { serverName, requestsEnabled: false } });
    await request.put(`${api}/settings`, { headers, data: { serverName, tmdbKey: "" } });
    await adult.close();
    await kids.close();
    stub.close();
  }
});
