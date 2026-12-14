import { expect, test, type Page } from "@playwright/test";
import { api, leavePlayer, quiet, seed, signIn } from "../../../playwright/support";

test.describe.configure({ mode: "serial" });
test.beforeEach(({ page }) => page.addInitScript(quiet));
test.afterEach(leavePlayer);

/** Opens path in the app, as a link would; Back returns to where it was. */
const open = (page: Page, path: string) =>
  page.evaluate((p) => {
    history.pushState(null, "", p);
    dispatchEvent(new PopStateEvent("popstate"));
  }, path);
const pill = (page: Page) => page.getByRole("button", { name: /Playback quality/ });
const time = (page: Page) => page.evaluate(() => document.querySelector("video")?.currentTime ?? 0);
const played = async (page: Page, seconds: number) => {
  await expect.poll(() => time(page), { timeout: 30_000 }).toBeGreaterThan(seconds);
  // Two seconds into playing the controls fade and take no click; the pointer brings them back.
  await page.mouse.move(400, 300);
};
const movie = async (request: Parameters<typeof seed>[0], name: RegExp) => {
  const headers = await seed(request);
  const items = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  return { headers, id: items.find((m: { parsedTitle: string }) => name.test(m.parsedTitle)).id };
};

test("a fixture plays, the server's decision shows on the pill, and the paused position is saved", async ({
  page,
  request,
}) => {
  const { headers, id } = await movie(request, /h264-high41/);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  // A position an earlier spec left near the 10 s fixture's end would resume into watched.
  await request.delete(`${api}/profiles/${me.account.id}/watch-state/${id}`, { headers });
  await signIn(page);
  await open(page, `/play/${id}`);
  await expect(pill(page)).toContainText(/Direct play|Video transcode/);
  await played(page, 5);
  await page.getByRole("button", { name: "Pause" }).click();
  const at = await time(page);
  await expect(async () => {
    const w = await request.get(`${api}/profiles/${me.account.id}/watch-state/${id}`, { headers });
    expect((await w.json()).positionMs).toBeGreaterThan(Math.max(0, at * 1000 - 2000));
  }).toPass({ timeout: 10_000 });
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
});

test("a lower quality is decided by the server as a transcode and plays through HLS", async ({
  page,
  request,
}) => {
  const { id } = await movie(request, /hdr10-main10/);
  await signIn(page);
  await open(page, `/play/${id}?pos=0`);
  await pill(page).waitFor();
  await played(page, 1);
  await pill(page).click();
  const lower = page.getByRole("menuitemradio").filter({ hasText: "Transcode" }).first();
  await expect(lower).toBeVisible();
  await lower.click();
  await expect(pill(page)).toContainText(/Video transcode/);
  await played(page, 1);
});

test("copied video resumes, skips and scrubs on one timeline without falling back", async ({
  page,
  request,
}) => {
  const { headers, id } = await movie(request, /^Toy Story$/);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  await request.put(`${api}/profiles/${me.account.id}/watch-state/${id}`, {
    headers,
    data: { positionMs: 25_890, watched: false },
  });
  // Skip back is the profile's own amount; skip forward stays as it was.
  await request.put(`${api}/profiles/${me.account.id}/preferences`, {
    headers,
    data: { skipForwardSeconds: 10, skipBackSeconds: 20 },
  });
  const failures: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/events")) failures.push(r.url());
  });
  try {
    await signIn(page);
    await open(page, `/play/${id}`);
    await played(page, 27);
    // Each seek must land near its target and keep playing from there.
    const seek = async (act: () => Promise<void>, near: number) => {
      await page.mouse.move(400, 300);
      await act();
      await expect.poll(() => time(page), { timeout: 30_000 }).toBeGreaterThan(near + 1);
      expect(await time(page)).toBeLessThan(near + 8);
    };
    await seek(() => page.getByRole("button", { name: "Forward 10 seconds" }).click(), 37);
    await seek(() => page.getByRole("button", { name: "Back 20 seconds" }).click(), 18);
    const bar = (await page.locator(".seek").boundingBox())!;
    await seek(() => page.mouse.click(bar.x + bar.width * 0.2, bar.y + bar.height / 2), 10);
    // A player anchored on a misplaced segment reports the wrong length.
    await expect
      .poll(() => page.evaluate(() => document.querySelector("video")!.duration), {
        timeout: 30_000,
      })
      .toBeCloseTo(51.1, 0);
    expect(failures).toEqual([]);
  } finally {
    await request.put(`${api}/profiles/${me.account.id}/preferences`, {
      headers,
      data: { skipBackSeconds: 10 },
    });
  }
});

test("a title with chapters moves by them from its chapter line, Shift and its list", async ({
  page,
  request,
}) => {
  const { id } = await movie(request, /chapters/);
  await signIn(page);
  await open(page, `/play/${id}?pos=0`);
  await played(page, 0.5);
  // Paused, the 10 s fixture does not run out under the steps.
  await page.getByRole("button", { name: "Pause" }).click();
  const near = (s: number) => expect.poll(() => time(page)).toBeCloseTo(s, 0);
  await page.getByRole("button", { name: "Next chapter" }).click();
  await near(3);
  // A fixture's chapters may be untitled, so the line is matched by number.
  await expect(page.getByRole("button", { name: /^Chapters: 2 / })).toBeVisible();
  await page.keyboard.press("Shift+ArrowRight");
  await near(7);
  await expect(page.getByRole("button", { name: "Next chapter" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.getByRole("button", { name: /^Chapters: 3 / }).click();
  await page.getByRole("menuitemradio").first().click();
  await near(0);
  await expect(page.getByRole("button", { name: /^Chapters: 1 / })).toBeVisible();
});

test("an AVI with MPEG-4 Part 2 video and MP3 audio plays through HLS", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  // The scan may still be on the TV folder.
  let guild: string | undefined;
  await expect(async () => {
    const items = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
    for (const i of items) {
      const files = (
        await (await request.get(`${api}/media-files?itemId=${i.id}`, { headers })).json()
      ).items;
      if (files[0]?.path.includes("The Guild - S01E01")) guild = i.id;
    }
    expect(guild).toBeDefined();
  }).toPass({ timeout: 60_000, intervals: [2000] });
  await signIn(page);
  await open(page, `/play/${guild}?pos=0`);
  await pill(page).waitFor();
  await played(page, 2);
  await expect(page.getByText("No way to play this on this device.")).toBeHidden();
});

test("a movies playlist's row plays and moves on to the next row when it ends", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  const items = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  const ids = ["Toy Story", "h264-high41"].map(
    (t) => items.find((m: { parsedTitle: string }) => m.parsedTitle.includes(t)).id,
  );
  const base = `${api}/profiles/${me.account.id}/playlists`;
  const list = await (
    await request.post(base, { headers, data: { name: "Double feature", kind: "movies" } })
  ).json();
  try {
    for (const itemId of ids)
      expect(
        (await request.post(`${base}/${list.id}/entries`, { headers, data: { itemId } })).ok(),
      ).toBeTruthy();
    await signIn(page);
    await open(page, `/play/${ids[0]}?playlist=${list.id}&n=0`);
    await expect
      .poll(() => page.evaluate(() => document.querySelector("video")?.duration ?? 0), {
        timeout: 30_000,
      })
      .toBeGreaterThan(10);
    await page.evaluate(() => {
      const v = document.querySelector("video")!;
      v.currentTime = v.duration - 0.5;
    });
    await expect(page.locator(".upnext")).toContainText("2 of 2 in Double feature");
    await page.getByRole("button", { name: "Play now" }).click();
    await expect(page).toHaveURL(new RegExp(`/play/${ids[1]}\\?playlist=${list.id}&n=1$`));
    await expect(page.locator("video")).toBeVisible();
  } finally {
    await leavePlayer({ page });
    await request.delete(`${base}/${list.id}`, { headers });
  }
});
