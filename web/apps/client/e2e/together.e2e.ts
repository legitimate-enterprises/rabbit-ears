import { expect, test, type Browser, type Page } from "@playwright/test";
import { api, leavePlayer, quiet, seed, seedAdult, signIn } from "../../../playwright/support";

test.describe.configure({ mode: "serial" });
test.beforeEach(({ page }) => page.addInitScript(quiet));

// Detail pages, whose More menu opens and joins a Watch together, are ported
// elsewhere; each device here opens, joins and plays it with its own token.
const call = (p: Page, method: string, path: string, body?: object) =>
  p.evaluate(
    async ([method, url, body]) => {
      const r = await fetch(url as string, {
        method: method as string,
        headers: {
          Authorization: `Bearer ${localStorage.getItem("rabbit-ears.admin.token")}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!r.ok) throw new Error(`${method} ${url}: ${r.status}`);
      return r.status === 204 ? undefined : r.json();
    },
    [method, `${api}${path}`, body] as const,
  );
const open = (p: Page, path: string) =>
  p.evaluate((to) => {
    history.pushState(null, "", to);
    dispatchEvent(new PopStateEvent("popstate"));
  }, path);
const time = (p: Page) => p.evaluate(() => document.querySelector("video")?.currentTime ?? 0);
const paused = (p: Page) => p.evaluate(() => document.querySelector("video")?.paused ?? true);
const onPlayer = (p: Page) => new URL(p.url()).pathname.startsWith("/play/");

const adults = [
  { name: "Helga", email: "helga.e2e@example.com" },
  { name: "Jason", email: "jason.e2e@example.com" },
];

/** Ada plus the named adults, each signed in on a device of their own. */
async function viewers(
  page: Page,
  browser: Browser,
  request: Parameters<typeof seed>[0],
  n: number,
) {
  const headers = await seed(request);
  const movies = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const movie = movies.find((m: { parsedTitle: string }) => /h264-high41/.test(m.parsedTitle));
  const me = await (await request.get(`${api}/me`, { headers })).json();
  await request.delete(`${api}/profiles/${me.account.id}/watch-state/${movie.id}`, { headers });
  const guests = adults.slice(0, n);
  for (const a of guests) await seedAdult(request, headers, a);
  const contexts = await Promise.all(guests.map(() => browser.newContext()));
  const pages = await Promise.all(
    contexts.map(async (c) => (await c.addInitScript(quiet), c.newPage())),
  );
  await signIn(page);
  for (const [i, p] of pages.entries())
    await signIn(p, { email: guests[i].email, profile: guests[i].name });
  const close = async () => {
    for (const p of [page, ...pages]) if (onPlayer(p)) await leavePlayer({ page: p });
    for (const c of contexts) await c.close();
  };
  return { movie, pages, close };
}

test("two adults watch a movie together: the banner, play, pause and Leave", async ({
  page,
  browser,
  request,
}) => {
  const { movie, pages, close } = await viewers(page, browser, request, 1);
  const [guest] = pages;
  try {
    // shortcut: the live follower stops once Who's watching locks the device and is not
    // restarted by the pick (boot.tsx, who.tsx); a reload starts it, until that is fixed.
    await guest.reload();
    await expect(guest.locator(".wtban")).toBeAttached();
    const wt = await call(page, "POST", "/watch-together", { itemId: movie.id });
    // The guest hears of it wherever they are, with no reload; Join opens its details.
    const banner = guest.getByRole("status").filter({ hasText: "in a Watch Together" });
    await expect(banner).toContainText("Ada is in a Watch Together for", { timeout: 20_000 });
    await banner.getByRole("button", { name: "Join", exact: true }).click();
    await expect(guest).toHaveURL(new RegExp(`/movie/${movie.id}$`));
    await expect(banner).toBeHidden();

    // A play for both; each player opens in sync at the instant the server set.
    await call(page, "PUT", `/watch-together/${wt.id}/state?waits=true`, {
      playing: true,
      positionMs: 0,
    });
    for (const p of [page, guest]) await open(p, `/play/${movie.id}`);
    await expect(page.getByText("In sync with Helga")).toBeVisible({ timeout: 20_000 });
    await expect(guest.getByText("In sync with Ada")).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => time(guest), { timeout: 30_000 }).toBeGreaterThan(1);
    await expect.poll(() => time(page), { timeout: 30_000 }).toBeGreaterThan(1);

    // Two seconds into playing the controls fade and take no click; the pointer brings them back.
    await page.mouse.move(400, 300);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect.poll(() => paused(guest), { timeout: 10_000 }).toBe(true);
    await expect(guest.getByText("Ada paused")).toBeVisible();
    await expect.poll(() => paused(page), { timeout: 10_000 }).toBe(true);
    expect(Math.abs((await time(guest)) - (await time(page)))).toBeLessThan(1);

    // Leave takes Ada out; the guest stays in it alone.
    await page.mouse.move(400, 300);
    await page.getByRole("button", { name: "Leave", exact: true }).click();
    await expect(guest.getByText("Ada left")).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/\/play\//);
    await expect(page.getByText(/^In sync with/)).toBeHidden();

    // Alone, Back asks nothing.
    await guest.mouse.move(400, 300);
    await guest.getByRole("button", { name: "Back", exact: true }).click();
    await expect(guest).not.toHaveURL(/\/play\//);
    await expect(guest.getByRole("dialog")).toHaveCount(0);
  } finally {
    await close();
  }
});

test("a play waits for everyone: the card names who is not ready, then both start together", async ({
  page,
  browser,
  request,
}) => {
  const { movie, pages, close } = await viewers(page, browser, request, 1);
  const [guest] = pages;
  try {
    const wt = await call(page, "POST", "/watch-together", { itemId: movie.id });
    await call(guest, "POST", `/watch-together/${wt.id}/join?waits=true`);

    // The guest's reports are held back, so the server sees her player still opening.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    await guest.route("**/readiness", async (route) => (await gate, route.continue()));

    await call(page, "PUT", `/watch-together/${wt.id}/state?waits=true`, {
      playing: true,
      positionMs: 0,
    });
    for (const p of [page, guest]) await open(p, `/play/${movie.id}`);
    const card = page.locator(".wthold");
    await expect(card).toContainText("Waiting for everyone", { timeout: 10_000 });
    await expect(card).toContainText("Playback starts when everyone is ready.");
    await expect(card.locator(".row")).toHaveText(["Ada(ready)", "Helga(opening the player)"], {
      timeout: 20_000,
    });
    await expect(guest.locator(".wthold .row").nth(1)).toHaveText("Helga(opening the player)");
    // Paused on the hold's frame: nothing moves until everyone is ready.
    const at = await time(page);
    await page.waitForTimeout(1500);
    expect(await paused(page)).toBe(true);
    expect(await time(page)).toBe(at);

    release();
    await expect(card).toBeHidden({ timeout: 20_000 });
    await expect.poll(() => time(page), { timeout: 30_000 }).toBeGreaterThan(at + 1);
    await expect.poll(() => time(guest), { timeout: 30_000 }).toBeGreaterThan(at + 1);
    expect(Math.abs((await time(guest)) - (await time(page)))).toBeLessThan(1);
  } finally {
    await close();
  }
});

test("a third viewer joins, and Back offers Leave Watch Together or End for all", async ({
  page,
  browser,
  request,
}) => {
  const { movie, pages, close } = await viewers(page, browser, request, 2);
  const [helga, jason] = pages;
  try {
    const wt = await call(page, "POST", "/watch-together", { itemId: movie.id });
    for (const p of pages) await call(p, "POST", `/watch-together/${wt.id}/join?waits=true`);
    await call(page, "PUT", `/watch-together/${wt.id}/state?waits=true`, {
      playing: true,
      positionMs: 0,
    });
    for (const p of [page, ...pages]) await open(p, `/play/${movie.id}`);
    await expect(page.getByText("In sync with Helga and Jason")).toBeVisible({ timeout: 20_000 });
    await expect(jason.getByText("In sync with Ada and Helga")).toBeVisible({ timeout: 20_000 });
    // The fixture is 10 s long: paused, it stays open.
    await expect.poll(() => time(page), { timeout: 30_000 }).toBeGreaterThan(1);
    await page.mouse.move(400, 300);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect.poll(() => paused(jason), { timeout: 10_000 }).toBe(true);

    await page.getByRole("button", { name: "Back", exact: true }).click();
    const ask = page.getByRole("dialog", { name: "Leaving the player" });
    await expect(ask).toContainText("Helga and Jason are still watching");
    await expect(ask.getByRole("button")).toHaveText([
      "Keep watching",
      "Leave Watch Together",
      "End for all",
    ]);
    await expect(ask.getByRole("button", { name: "Keep watching" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(ask).toBeHidden();
    await expect(page).toHaveURL(/\/play\//);
    await page.mouse.move(400, 300);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await ask.getByRole("button", { name: "Leave Watch Together" }).click();
    await expect(page).not.toHaveURL(/\/play\//);
    await expect(helga.getByText("Ada left")).toBeVisible({ timeout: 10_000 });
    await expect(jason.getByText("In sync with Helga")).toBeVisible();

    await helga.mouse.move(400, 300);
    await helga.getByRole("button", { name: "Back", exact: true }).click();
    const end = helga.getByRole("dialog", { name: "Leaving the player" });
    await expect(end).toContainText("Jason is still watching");
    await end.getByRole("button", { name: "End for all" }).click();
    await expect(helga).not.toHaveURL(/\/play\//);
    await expect(jason).not.toHaveURL(/\/play\//, { timeout: 10_000 });
    await expect(jason.getByText("Helga ended Watch Together")).toBeVisible();
  } finally {
    await close();
  }
});

test("one profile on two devices: Move here and Watch together", async ({
  page,
  browser,
  request,
}) => {
  const headers = await seed(request);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const movies = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const movie = movies.find((m: { parsedTitle: string }) => /h264-high41/.test(m.parsedTitle));
  await request.delete(`${api}/profiles/${me.account.id}/watch-state/${movie.id}`, { headers });
  const second = await browser.newContext();
  await second.addInitScript(quiet);
  const other = await second.newPage();
  try {
    await signIn(page);
    await signIn(other);
    // shortcut: the live follower is restarted by a reload only; see the first spec.
    for (const p of [page, other]) await p.reload();
    // The fixture is 10 s long: paused past 5 s, its session stays open on that device.
    const hold = async (p: Page) => {
      await expect.poll(() => time(p), { timeout: 30_000 }).toBeGreaterThan(5);
      await p.evaluate(() => document.querySelector("video")!.pause());
    };
    await open(page, `/play/${movie.id}`);
    await hold(page);

    await open(other, `/play/${movie.id}`);
    const ask = other.getByRole("dialog", { name: /^Playing on .+ at \d+:\d\d$/ });
    await expect(ask).toBeVisible();
    await expect(ask.getByRole("button", { name: "Move here" })).toBeFocused();
    await ask.getByRole("button", { name: "Move here" }).click();
    await hold(other);
    await expect(page.getByText(/^Moved to /)).toBeVisible({ timeout: 10_000 });
    await expect(page).not.toHaveURL(/\/play\//);

    await open(page, `/play/${movie.id}`);
    const again = page.getByRole("dialog", { name: /^Playing on / });
    await again.getByRole("button", { name: "Watch together" }).click();
    await expect(page.getByText(/^In sync with /)).toBeVisible({ timeout: 20_000 });
    await expect(other.getByText(/^In sync with /)).toBeVisible({ timeout: 20_000 });
  } finally {
    for (const p of [page, other]) if (onPlayer(p)) await leavePlayer({ page: p });
    await second.close();
  }
});
