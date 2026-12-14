import { expect, test } from "@playwright/test";
import { api, quiet, seed, signIn } from "../../../playwright/support";

test.describe.configure({ mode: "serial" });
test.beforeEach(({ page }) => page.addInitScript(quiet));

const christmas = `${api}/occasions/00000000-0000-7000-9000-000000000001`;

test("an occasion's wash fills the viewport, and one turned off is not found", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const o = await (await request.get(christmas, { headers })).json();
  const put = (changes: object) =>
    request.put(christmas, {
      headers,
      data: {
        name: o.name,
        month: o.month,
        day: o.day,
        active: true,
        daysBefore: o.daysBefore,
        daysAfter: o.daysAfter,
        keywordIds: o.keywordIds,
        colors: ["#1f6b45", "#b3263e", "#e0b252"],
        wash: { strength: 200, brightness: 15, sharpness: 0, reach: 100 },
        ...changes,
      },
    });
  expect((await put({})).ok()).toBeTruthy();
  try {
    await signIn(page);
    await page.goto(`/occasion/${o.id}`);
    await expect(page.getByRole("heading", { level: 1, name: o.name })).toBeVisible();
    const wash = page.locator("main .wash");
    // A browser that refused the gradient would compute none.
    await expect
      .poll(() =>
        wash.evaluate(
          (e) => getComputedStyle(e).backgroundImage.split("radial-gradient").length - 1,
        ),
      )
      .toBe(3);
    expect(await wash.evaluate((e) => getComputedStyle(e).position)).toBe("fixed");
    expect(await wash.boundingBox()).toMatchObject({ x: 0, y: 0, ...page.viewportSize() });

    expect((await put({ active: false })).ok()).toBeTruthy();
    await page.reload();
    await expect(page.locator("main p.err")).toHaveText("Not found");
    await expect(page.locator("main .wash")).toHaveCount(0);
  } finally {
    await put({ active: o.active, colors: o.colors, wash: o.wash });
  }
});
