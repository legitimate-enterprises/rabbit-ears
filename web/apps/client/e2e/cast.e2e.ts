import { expect, test } from "@playwright/test";
import { api, leavePlayer, quiet, seed, signIn } from "../../../playwright/support";

test.beforeEach(({ page }) => page.addInitScript(quiet));
test.afterEach(leavePlayer);

// The Cast sender SDK is Google's script: the player asks nothing of Google until Cast is pressed.
test("the player loads Google's Cast SDK only when Cast is pressed, and only in Chromium", async ({
  page,
  request,
  browserName,
}) => {
  // The receiver as if registered: the dev server's sender module with an App ID.
  await page.route("**/src/player/cast/sender.ts*", async (route) => {
    const res = await route.fetch();
    const body = (await res.text()).replace(
      'CAST_APP_ID = "REPLACE_ME"',
      'CAST_APP_ID = "E2E00000"',
    );
    expect(body).toContain('"E2E00000"');
    await route.fulfill({ response: res, body });
  });
  const google: string[] = [];
  page.on(
    "request",
    (r) => new URL(r.url()).hostname.endsWith("gstatic.com") && google.push(r.url()),
  );
  await page.route("https://www.gstatic.com/**", (route) => route.abort());

  // The receiver can reach the server only at an https public URL, which the e2e server lacks.
  await page.route("**/api/v2/health", async (route) => {
    const res = await route.fetch();
    await route.fulfill({
      response: res,
      json: { ...(await res.json()), publicUrl: "https://media.example.com" },
    });
  });

  const headers = await seed(request);
  const items = (await (await request.get(`${api}/items?kind=movie`, { headers })).json()).items;
  await signIn(page);
  await page.goto(`/play/${items[0].id}`);
  await expect(page.getByRole("button", { name: /Playback quality/ })).toBeVisible();
  const cast = page.getByRole("button", { name: "Cast" });
  if (browserName !== "chromium") {
    await expect(cast).toHaveCount(0);
    expect(google).toEqual([]);
    return;
  }
  await page.mouse.move(400, 300);
  await expect(cast).toBeVisible();
  expect(google).toEqual([]);
  await cast.click();
  await expect
    .poll(() => google)
    .toEqual(["https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1"]);
  await expect(page.getByRole("status").filter({ hasText: "Cast is not available" })).toBeVisible();
});
