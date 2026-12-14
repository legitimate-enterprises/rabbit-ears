import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { api, quiet, scanSoon, seed, signIn } from "../../../playwright/support";

test.beforeEach(({ page }) => page.addInitScript(quiet));

test("a started movie's poster shows how much of it is watched", async ({ page, request }) => {
  const headers = await seed(request);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  // The shared fixtures are all under a minute, which a scan gives no runtime; this movie runs 2.
  const dir = mkdtempSync(join(tmpdir(), "rabbit-ears-watched-"));
  execFileSync("ffmpeg", [
    ...["-v", "error", "-f", "lavfi", "-i", "color=size=64x36:rate=1:duration=120"],
    ...["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"],
    join(dir, "Long Walk (2003).mp4"),
  ]);
  const lib = await (
    await request.post(`${api}/libraries`, { headers, data: { name: "Walks", kind: "movies" } })
  ).json();
  try {
    await request.post(`${api}/libraries/${lib.id}/folders`, { headers, data: { path: dir } });
    let movie: { id: string } | undefined;
    await expect(async () => {
      await scanSoon(request, headers, lib.id);
      const items = (await (await request.get(`${api}/items?kind=movie`, { headers })).json())
        .items;
      movie = items.find(
        (i: { parsedTitle: string; metadata?: { runtimeMinutes?: number } }) =>
          i.parsedTitle === "Long Walk" && i.metadata?.runtimeMinutes === 2,
      );
      expect(movie).toBeTruthy();
    }).toPass({ timeout: 80_000, intervals: [2000] });
    await request.put(`${api}/profiles/${me.account.id}/watch-state/${movie!.id}`, {
      headers,
      data: { positionMs: 30_000, watched: false },
    });
    await signIn(page);
    await page
      .getByRole("navigation", { name: "Library" })
      .getByRole("link", { name: "Movies" })
      .click();
    const poster = page.locator("a.poster").and(page.getByRole("link", { name: /Long Walk/ }));
    await expect(poster.getByRole("img", { name: "25 percent watched" })).toBeVisible();
    // The In progress filter keeps only what is started. Other specs may have started more, so
    // one movie is made unstarted to see it go.
    const other = (
      await (await request.get(`${api}/items?kind=movie`, { headers })).json()
    ).items.find((i: { id: string }) => i.id !== movie!.id);
    await request.delete(`${api}/profiles/${me.account.id}/watch-state/${other.id}`, { headers });
    const shown = page.locator(".grid a.poster");
    await expect(shown.and(page.locator(`[href="/movie/${other.id}"]`))).toHaveCount(1);
    await page
      .getByRole("group", { name: "Filter" })
      .getByRole("button", { name: "In progress" })
      .click();
    await expect(shown.and(page.locator(`[href="/movie/${other.id}"]`))).toHaveCount(0);
    await expect(shown.and(page.locator(`[href="/movie/${movie!.id}"]`))).toHaveCount(1);
  } finally {
    await request.delete(`${api}/libraries/${lib.id}`, { headers });
    rmSync(dir, { recursive: true, force: true });
  }
});
