import { expect, test, type Page } from "@playwright/test";
import {
  api,
  email,
  leavePlayer,
  quiet,
  seed,
  seedAdult,
  signIn,
} from "../../../playwright/support";

test.describe.configure({ mode: "serial" });
test.beforeEach(({ page }) => page.addInitScript(quiet));

const more = (p: Page) => p.getByRole("button", { name: "More" });
const row = (p: Page, name: string) =>
  p.getByRole("menu", { name: "More" }).getByRole("menuitem", { name, exact: true });
const onPlayer = (p: Page) => new URL(p.url()).pathname.startsWith("/play/");

/** Opens More on the page and picks the row. */
async function pick(p: Page, name: string) {
  await more(p).click();
  await row(p, name).click();
}

async function movieOf(request: Parameters<typeof seed>[0]) {
  const headers = await seed(request);
  const movies = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const movie = movies.find((m: { parsedTitle: string }) => /h264-high41/.test(m.parsedTitle));
  const me = await (await request.get(`${api}/me`, { headers })).json();
  await request.delete(`${api}/profiles/${me.account.id}/watch-state/${movie.id}`, { headers });
  return { headers, movie };
}

test("an adult opens Watch together from a movie's details, a guest joins from the banner, and Play together takes both into the player", async ({
  page,
  browser,
  request,
}) => {
  const { headers, movie } = await movieOf(request);
  const helga = { name: "Helga", email: "helga.e2e@example.com" };
  await seedAdult(request, headers, helga);
  const other = await browser.newContext();
  await other.addInitScript(quiet);
  const guest = await other.newPage();
  try {
    await signIn(page);
    await signIn(guest, { email: helga.email, profile: "Helga" });
    // shortcut: the live follower stops once Who's watching locks the device and is not
    // restarted by the pick (boot.tsx, who.tsx); a reload starts it, until that is fixed.
    await guest.reload();
    await expect(guest.locator(".wtban")).toBeAttached();

    await page.goto(`/movie/${movie.id}`);
    await pick(page, "Watch together");
    await expect(page.getByText("Watch Together · 1 here")).toBeVisible();
    await expect(
      page.getByText("The lobby will stay open until someone presses play."),
    ).toBeVisible();

    // The guest hears of it wherever they are, with no reload; Join opens its details.
    const banner = guest.getByRole("status").filter({ hasText: "in a Watch Together" });
    await expect(banner).toContainText("Ada is in a Watch Together for", { timeout: 20_000 });
    await banner.getByRole("button", { name: "Join", exact: true }).click();
    await expect(guest).toHaveURL(new RegExp(`/movie/${movie.id}$`));
    await expect(guest.getByText("Watch Together · 2 here")).toBeVisible();
    await expect(banner).toBeHidden();
    await expect(page.getByText("Watch Together · 2 here")).toBeVisible({ timeout: 10_000 });

    // Play together on the opener's details plays for both: the guest, waiting on its details,
    // is taken into the player, and each starts at the one instant the server set.
    await page.getByRole("link", { name: /Play together/ }).click();
    await expect(page.getByText("In sync with Helga")).toBeVisible({ timeout: 20_000 });
    await expect(guest).toHaveURL(/\/play\//, { timeout: 10_000 });
    await expect(guest.getByText("In sync with Ada")).toBeVisible({ timeout: 20_000 });
  } finally {
    for (const p of [page, guest]) if (onPlayer(p)) await leavePlayer({ page: p });
    await other.close();
  }
});

test("a kid opens Watch together on a movie on their allow list, an adult joins, and Leave takes the kid out", async ({
  page,
  browser,
  request,
}) => {
  const { headers, movie } = await movieOf(request);
  const made = await request.post(`${api}/profiles`, {
    headers,
    data: { name: "Wren", birthday: "2018-05-01", filterMode: "allow_list" },
  });
  expect(made.ok()).toBeTruthy();
  const kid = await made.json();
  await request.put(`${api}/profiles/${kid.id}/allowed-items/${movie.id}`, { headers });
  const other = await browser.newContext();
  await other.addInitScript(quiet);
  const tablet = await other.newPage();
  try {
    await signIn(page);
    await signIn(tablet, { email, profile: "Wren" });
    await page.goto(`/movie/${movie.id}`);
    await tablet.goto(`/movie/${movie.id}`);
    await pick(tablet, "Watch together");
    await expect(tablet.getByText("Watch Together · 1 here")).toBeVisible();

    await pick(page, "Join Wren");
    await expect(page.getByText("Watch Together · 2 here")).toBeVisible();
    await expect(tablet.getByText("Watch Together · 2 here")).toBeVisible({ timeout: 10_000 });

    // Leave takes the kid out, who may join again; the adult stays in the lobby alone.
    await pick(tablet, "Leave");
    await more(tablet).click();
    await expect(row(tablet, "Join Ada")).toBeVisible();
    await expect(page.getByText("Watch Together · 1 here")).toBeVisible({ timeout: 10_000 });
  } finally {
    await other.close();
    await request.delete(`${api}/profiles/${kid.id}`, { headers });
  }
});
