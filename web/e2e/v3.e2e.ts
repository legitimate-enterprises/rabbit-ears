import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import {
  api,
  email,
  leavePlayer,
  quiet,
  seed,
  seedAdult,
  seedMusic,
  seedTV,
  signIn,
} from "./support";

test.describe.configure({ mode: "serial" });

test.beforeEach(({ page }) => page.addInitScript(quiet));

const tab = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Library" }).getByRole("link", { name, exact: true });
const mini = (page: Page) => page.getByRole("region", { name: "Music player" });

async function openAlbum(page: Page) {
  await tab(page, "Music").click();
  await page
    .getByRole("region", { name: "Albums" })
    .getByRole("link", { name: /First Light/ })
    .click();
  await expect(page.getByRole("heading", { name: "First Light" })).toBeVisible();
}

test("an adult plays an album through to its end and it is recently played", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  await seedMusic(request, headers);
  await signIn(page);
  await openAlbum(page);
  await page.getByRole("main").getByRole("button", { name: "Play", exact: true }).click();

  // Each fixture song is 3 s; the queue moves on only when one ends.
  await expect(mini(page)).toContainText("Opening");
  await expect(mini(page)).toContainText("Second Wind", { timeout: 20_000 });
  await expect(mini(page)).toContainText("Last Call", { timeout: 20_000 });
  await expect(mini(page)).toBeHidden({ timeout: 20_000 });

  const me = await (await request.get(`${api}/me`, { headers })).json();
  const recent = await (
    await request.get(`${api}/profiles/${me.account.id}/music/recently-played?kind=album`, {
      headers,
    })
  ).json();
  expect(recent.items[0]?.album?.title).toBe("First Light");
});

test("Now playing keeps the stream's details behind the art, and a song goes into a playlist that plays", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  await seedMusic(request, headers);
  await signIn(page);
  await openAlbum(page);
  await page.getByRole("main").getByRole("button", { name: "Play", exact: true }).click();
  await expect(mini(page)).toContainText("Opening");
  await mini(page).getByRole("button", { name: "Pause" }).click();
  await mini(page).getByTitle("Now playing").click();

  // The stream is not narrated; its details sit behind the art.
  const np = page.getByRole("region", { name: "Now playing" });
  await expect(np).not.toContainText("Direct play");
  await np.getByRole("button", { name: "File details" }).click();

  // The server's answer: a FLAC file the browser plays as it is.
  const details = np.getByRole("region", { name: "Audio details" });
  await expect(details.getByText("Lossless", { exact: true })).toBeVisible();
  await expect(details).toContainText("FLAC");
  await expect(details).toContainText("Direct play");
  await np.getByRole("button", { name: "File details" }).click();
  await expect(details).toBeHidden();

  await np.getByRole("button", { name: "Add to playlist" }).click();
  const add = page.getByRole("dialog", { name: "Add to playlist" });
  await add.getByLabel("New playlist").fill("Road trip");
  await add.getByRole("button", { name: "Create and add" }).click();
  await expect(np.getByRole("button", { name: "Added to Road trip" })).toBeVisible();

  await tab(page, "Music").click();
  await page
    .getByRole("navigation", { name: "View" })
    .getByRole("link", { name: "Playlists" })
    .click();
  await page.getByRole("link", { name: /Road trip/ }).click();
  await expect(page.getByRole("heading", { name: "Road trip" })).toBeVisible();
  const entries = page.getByRole("region", { name: "Entries" });
  await expect(entries).toContainText("Opening");
  await page.getByRole("main").getByRole("button", { name: "Play", exact: true }).click();
  await expect(mini(page)).toContainText("Opening");

  // Playing from a playlist stamps it, so Recently played can list it.
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const pls = await (
    await request.get(`${api}/profiles/${me.account.id}/playlists?kind=music`, { headers })
  ).json();
  const road = pls.items.find((p: { name: string }) => p.name === "Road trip");
  expect(road.itemCount).toBe(1);
  await expect
    .poll(
      async () =>
        (
          await (
            await request.get(`${api}/profiles/${me.account.id}/playlists/${road.id}`, {
              headers,
            })
          ).json()
        ).lastPlayedAt,
    )
    .toBeTruthy();

  await entries.getByRole("button", { name: "Remove Opening" }).click();
  await expect(entries).toContainText("Nothing here yet.");
  await page.getByRole("main").getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("link", { name: /Road trip/ })).toHaveCount(0);
});

const pick = (page: Page, name: RegExp | string) =>
  page.getByRole("main").getByRole("link", { name }).first();

/**
 * Makes the playlist the first time; a movie's or show's Add to playlist is in its More menu.
 */
async function addToList(page: Page, list: string, inMore = true) {
  if (inMore) {
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Add to playlist" }).click();
  } else await page.getByRole("button", { name: "Add to playlist" }).click();
  const dlg = page.getByRole("dialog", { name: "Add to playlist" });
  await expect(dlg.getByText("Loading")).toBeHidden();
  const existing = dlg.getByRole("button", { name: list, exact: true });
  if (await existing.count()) await existing.click();
  else {
    await dlg.getByLabel("New playlist").fill(list);
    await dlg.getByRole("button", { name: "Create and add" }).click();
  }
  await expect(dlg).toBeHidden();
}

async function openList(page: Page, tabName: string, list: string) {
  await tab(page, tabName).click();
  await page
    .getByRole("navigation", { name: "View" })
    .getByRole("link", { name: "Playlists" })
    .click();
  await page.getByRole("link", { name: new RegExp(list) }).click();
  await expect(page.getByRole("heading", { name: list })).toBeVisible();
}

/** Plays the playlist's first row, runs it to its end and takes Up next; true for the second row. */
async function advances(page: Page) {
  await page.getByRole("main").getByRole("button", { name: "Play", exact: true }).click();
  await expect(page).toHaveURL(/#\/play\/[0-9a-f-]{36}\?playlist=[0-9a-f-]{36}&n=0$/);
  const video = () => page.evaluate(() => document.querySelector("video")?.duration ?? 0);
  await expect.poll(video, { timeout: 30_000 }).toBeGreaterThan(10);
  await page.evaluate(() => {
    const v = document.querySelector("video")!;
    v.currentTime = v.duration - 0.5;
  });
  await page.getByRole("button", { name: "Play now" }).click();
  await expect(page).toHaveURL(/&n=1$/);
  await expect(page.locator("video")).toBeVisible();
}

async function deleteList(
  request: APIRequestContext,
  headers: { Authorization: string },
  name: string,
) {
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const base = `${api}/profiles/${me.account.id}/playlists`;
  const all = await (await request.get(base, { headers })).json();
  for (const p of all.items.filter((x: { name: string }) => x.name === name))
    await request.delete(`${base}/${p.id}`, { headers });
}

test("a movies playlist plays its movies in order and moves on when one ends", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  await signIn(page);
  await tab(page, "Movies").click();
  await pick(page, /Toy Story/).click();
  await addToList(page, "Double feature");
  await tab(page, "Movies").click();
  await pick(page, /h264-high41/).click();
  await addToList(page, "Double feature");

  await openList(page, "Movies", "Double feature");
  await expect(page.getByRole("region", { name: "Entries" }).locator(".qrow")).toHaveCount(2);
  await advances(page);

  await deleteList(request, headers, "Double feature");
});

test("a tv playlist holds a show as one row, plays its episodes and moves on", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  await seedTV(request, headers);
  await signIn(page);
  await tab(page, "TV").click();
  await pick(page, /Signal Hour/).click();
  await addToList(page, "Binge");

  await openList(page, "TV", "Binge");
  const entries = page.getByRole("region", { name: "Entries" });
  await expect(entries.locator(".qrow")).toHaveCount(1);
  await expect(entries).toContainText("Signal Hour");
  await advances(page);

  await deleteList(request, headers, "Binge");
});

test("an episode's Next opens the next episode in place of it, so Back returns to the season", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  await seedTV(request, headers);
  await signIn(page);
  await tab(page, "TV").click();
  await pick(page, /Signal Hour/).click();
  await pick(page, /Season 1/).click();
  await expect(page).toHaveURL(/#\/season\//);
  // An earlier spec may have watched it, which changes the mark its name starts with.
  await page.getByRole("region", { name: "Episodes" }).getByRole("link").first().click();
  await expect(page.getByRole("heading", { name: /^1\. / })).toBeVisible();
  const next = page.getByRole("region", { name: "Next episode" });
  const previous = page.getByRole("region", { name: "Previous episode" });
  await expect(next.getByRole("heading", { name: "Next episode" })).toBeVisible();
  await expect(next.locator("b")).not.toHaveText(/^\d+\. /);
  await expect(previous).toHaveCount(0);
  await next.getByRole("link").click();
  await expect(page.getByRole("heading", { name: /^2\. / })).toBeVisible();
  await expect(previous.getByRole("link")).toHaveCount(1);
  await expect(next).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/#\/season\//);
});

test("a show's Shuffle plays each episode once from its start, never asking the server what follows", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  await seedTV(request, headers);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const states = `${api}/profiles/${me.account.id}/watch-state`;
  const eps = (await (await request.get(`${api}/items?kind=episode`, { headers })).json()).items;
  // Half-watched, each would resume at 20 s.
  for (const e of eps)
    await request.put(`${states}/${e.id}`, {
      headers,
      data: { positionMs: 20_000, watched: false },
    });
  const asked: string[] = [];
  const starts: { itemId: string; positionMs?: number }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/up-next/")) asked.push(r.url());
    if (r.method() === "POST" && r.url().endsWith("/playback/sessions"))
      starts.push(r.postDataJSON());
  });
  try {
    await signIn(page);
    await tab(page, "TV").click();
    await pick(page, /Signal Hour/).click();
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Shuffle" }).click();
    await expect(page).toHaveURL(/\?pos=0&shuffle=0$/);
    await expect(page.locator("video")).toBeVisible();
    await page.mouse.move(400, 300);
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(page).toHaveURL(/\?pos=0&shuffle=1$/);
    await expect.poll(() => starts.length).toBe(2);
    await expect(page.locator("video")).toBeVisible();
    await page.mouse.move(400, 300);
    await expect(page.getByRole("button", { name: "Back", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Next", exact: true })).toHaveCount(0);
    expect(starts.map((s) => s.positionMs)).toEqual([0, 0]);
    expect(starts.map((s) => s.itemId).sort()).toEqual(eps.map((e: { id: string }) => e.id).sort());
    expect(asked).toEqual([]);
  } finally {
    await leavePlayer({ page });
    for (const e of eps) await request.delete(`${states}/${e.id}`, { headers });
  }
});

const openMovie = async (p: Page) => {
  await tab(p, "Movies").click();
  await p
    .locator("a.poster")
    .and(p.getByRole("link", { name: /h264-high41/ }))
    .click();
};
const time = (p: Page) => p.evaluate(() => document.querySelector("video")?.currentTime ?? 0);
const paused = (p: Page) => p.evaluate(() => document.querySelector("video")?.paused ?? true);

test("two adults watch a movie together: the banner, play, pause and Leave", async ({
  page,
  browser,
  request,
}) => {
  const headers = await seed(request);
  const helga = { name: "Helga", email: "helga.e2e@example.com" };
  await seedAdult(request, headers, helga);
  const other = await browser.newContext();
  await other.addInitScript(quiet);
  const guest = await other.newPage();
  try {
    await signIn(page);
    await signIn(guest, { email: helga.email, profile: "Helga" });
    await expect(guest.getByRole("heading", { name: "Recently added" })).toBeVisible();

    await openMovie(page);
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Watch together" }).click();
    await expect(page.getByText("Watch Together · 1 here")).toBeVisible();
    await expect(
      page.getByText("The lobby will stay open until someone presses play."),
    ).toBeVisible();

    // The guest hears of it wherever they are, with no reload.
    const banner = guest.getByRole("status").filter({ hasText: "started a Watch Together" });
    await expect(banner).toContainText("Ada started a Watch Together for", { timeout: 20_000 });
    await banner.getByRole("button", { name: "Join", exact: true }).click();
    await expect(guest.getByText("Watch Together · 2 here")).toBeVisible();
    await expect(banner).toBeHidden();
    await expect(page.getByText("Watch Together · 2 here")).toBeVisible({ timeout: 10_000 });

    // Play together on the opener's details plays for both: each player opens
    // and starts at the one instant the server set.
    await page.getByRole("link", { name: /Play together/ }).click();
    await expect(page.getByText("In sync with Helga")).toBeVisible();
    await expect(guest).toHaveURL(/#\/play\//, { timeout: 10_000 });
    await expect(guest.getByText("In sync with Ada")).toBeVisible();
    await expect.poll(() => time(guest), { timeout: 30_000 }).toBeGreaterThan(1);
    await expect.poll(() => time(page), { timeout: 30_000 }).toBeGreaterThan(1);

    // Two seconds into playing the controls fade and take no click; the pointer brings them back.
    await page.mouse.move(400, 300);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect.poll(() => paused(guest), { timeout: 10_000 }).toBe(true);
    await expect(guest.getByText("Ada paused")).toBeVisible();
    // Both paused at one instant, where the pause was sent.
    await expect.poll(() => paused(page), { timeout: 10_000 }).toBe(true);
    expect(Math.abs((await time(guest)) - (await time(page)))).toBeLessThan(1);

    // Leave takes the opener out; both play on, the guest alone in it.
    await page.getByRole("button", { name: "Leave", exact: true }).click();
    await expect(guest.getByText("Ada left")).toBeVisible({ timeout: 10_000 });
    await expect(guest.getByText(/^Watch TogetherLeave$/)).toBeVisible();
    await expect(page).toHaveURL(/#\/play\//);
    await expect(page.getByText(/^In sync with/)).toBeHidden();

    // Alone, Back asks nothing.
    await guest.mouse.move(400, 300);
    await guest.getByRole("button", { name: "Back", exact: true }).click();
    await expect(guest).not.toHaveURL(/#\/play\//);
    await expect(guest.getByRole("dialog")).toHaveCount(0);
  } finally {
    // Leaving the players ends both sessions before the next spec runs.
    for (const p of [page, guest]) await p.evaluate(() => (location.hash = "#/")).catch(() => {});
    await guest.waitForTimeout(500);
    await other.close();
  }
});

test("a play waits for everyone: the card names who is not ready, then both start together", async ({
  page,
  browser,
  request,
}) => {
  const headers = await seed(request);
  const helga = { name: "Helga", email: "helga.e2e@example.com" };
  await seedAdult(request, headers, helga);
  const other = await browser.newContext();
  await other.addInitScript(quiet);
  const guest = await other.newPage();
  try {
    await signIn(page);
    await signIn(guest, { email: helga.email, profile: "Helga" });
    await openMovie(page);
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Watch together" }).click();
    await openMovie(guest);
    await guest.getByRole("button", { name: "More" }).click();
    await guest.getByRole("menuitem", { name: "Join Ada", exact: true }).click();
    await expect(page.getByText("Watch Together · 2 here")).toBeVisible({ timeout: 10_000 });

    // The guest's reports are held back, so the server sees her player still opening.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    await guest.route("**/readiness", async (route) => (await gate, route.continue()));

    await page.getByRole("link", { name: /Play together/ }).click();
    await expect(guest).toHaveURL(/#\/play\//, { timeout: 10_000 });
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
    for (const p of [page, guest]) await p.evaluate(() => (location.hash = "#/")).catch(() => {});
    await guest.waitForTimeout(500);
    await other.close();
  }
});

test("a third viewer joins, and Back offers Leave Watch Together or End for all", async ({
  page,
  browser,
  request,
}) => {
  const headers = await seed(request);
  const adults = [
    { name: "Helga", email: "helga.e2e@example.com" },
    { name: "Jason", email: "jason.e2e@example.com" },
  ];
  for (const a of adults) await seedAdult(request, headers, a);
  const contexts = await Promise.all(adults.map(() => browser.newContext()));
  const [helga, jason] = await Promise.all(
    contexts.map(async (c) => (await c.addInitScript(quiet), c.newPage())),
  );
  try {
    await signIn(page);
    await signIn(helga, { email: adults[0].email, profile: "Helga" });
    await signIn(jason, { email: adults[1].email, profile: "Jason" });

    await openMovie(page);
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Watch together" }).click();
    await openMovie(helga);
    await helga.getByRole("button", { name: "More" }).click();
    await helga.getByRole("menuitem", { name: "Join Ada", exact: true }).click();
    await openMovie(jason);
    await jason.getByRole("button", { name: "More" }).click();
    await jason.getByRole("menuitem", { name: "Join Ada", exact: true }).click();
    await expect(jason.getByText("Watch Together · 3 here")).toBeVisible();
    await expect(page.getByText("Watch Together · 3 here")).toBeVisible({ timeout: 10_000 });

    await page.getByRole("link", { name: /Play together/ }).click();
    for (const p of [helga, jason]) await expect(p).toHaveURL(/#\/play\//, { timeout: 10_000 });
    await expect(page.getByText("In sync with Helga and Jason")).toBeVisible();
    await expect(jason.getByText("In sync with Ada and Helga")).toBeVisible();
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
    await expect(page).toHaveURL(/#\/play\//);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await ask.getByRole("button", { name: "Leave Watch Together" }).click();
    await expect(page).not.toHaveURL(/#\/play\//);
    await expect(helga.getByText("Ada left")).toBeVisible({ timeout: 10_000 });
    await expect(jason.getByText("In sync with Helga")).toBeVisible();

    await helga.mouse.move(400, 300);
    await helga.getByRole("button", { name: "Back", exact: true }).click();
    const end = helga.getByRole("dialog", { name: "Leaving the player" });
    await expect(end).toContainText("Jason is still watching");
    await end.getByRole("button", { name: "End for all" }).click();
    await expect(helga).not.toHaveURL(/#\/play\//);
    await expect(jason).not.toHaveURL(/#\/play\//, { timeout: 10_000 });
    await expect(jason.getByText("Helga ended Watch Together")).toBeVisible();
  } finally {
    for (const p of [page, helga, jason])
      await p.evaluate(() => (location.hash = "#/")).catch(() => {});
    await page.waitForTimeout(500);
    for (const c of contexts) await c.close();
  }
});

test("a kid opens Watch together on a movie on their allow list and an adult joins", async ({
  page,
  browser,
  request,
}) => {
  const headers = await seed(request);
  const movies = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const movie = movies.find((m: { parsedTitle: string }) => /h264-high41/.test(m.parsedTitle));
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
    await openMovie(tablet);
    await tablet.getByRole("button", { name: "More" }).click();
    await tablet.getByRole("menuitem", { name: "Watch together" }).click();
    await expect(tablet.getByText("Watch Together · 1 here")).toBeVisible();

    await openMovie(page);
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Join Wren", exact: true }).click();
    await expect(page.getByText("Watch Together · 2 here")).toBeVisible();
    await expect(tablet.getByText("Watch Together · 2 here")).toBeVisible({ timeout: 10_000 });

    // Leave takes the kid out, who may join again; the adult stays in the lobby alone.
    await tablet.getByRole("button", { name: "More" }).click();
    await tablet.getByRole("menuitem", { name: "Leave", exact: true }).click();
    await tablet.getByRole("button", { name: "More" }).click();
    await expect(tablet.getByRole("menuitem", { name: "Join Ada", exact: true })).toBeVisible();
    await expect(page.getByText("Watch Together · 1 here")).toBeVisible({ timeout: 10_000 });
  } finally {
    await other.close();
    await request.delete(`${api}/profiles/${kid.id}`, { headers });
  }
});
