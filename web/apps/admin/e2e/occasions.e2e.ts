import { expect, test } from "@playwright/test";
import { api, email, password, seed } from "../../../playwright/support";

const christmas = `${api}/occasions/00000000-0000-7000-9000-000000000001`;

test("the editor previews and saves an occasion's wash, and the list switches it off and on", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const o = await (await request.get(christmas, { headers })).json();
  const put = await request.put(christmas, {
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
    },
  });
  expect(put.ok()).toBeTruthy();

  await page.goto(`/admin/occasions/${o.id}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByLabel("Strength").fill("320");
  await expect
    .poll(() =>
      page
        .locator(".washpreview .wash")
        .evaluate((e) => getComputedStyle(e).backgroundImage.split("radial-gradient").length - 1),
    )
    .toBe(3);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  const saved = await (await request.get(christmas, { headers })).json();
  expect(saved.wash).toEqual({ strength: 320, brightness: 15, sharpness: 0, reach: 100 });

  await page.getByRole("link", { name: "‹ Occasions" }).click();
  const sw = page.getByRole("switch", { name: "Christmas active" });
  await expect(sw).toBeChecked();
  await expect(page.locator("tbody tr")).toHaveCount(16);
  await expect(page.getByRole("switch", { name: /active$/ })).toHaveCount(16);
  await sw.focus();
  await page.keyboard.press("Space");
  await expect(sw).not.toBeChecked();
  await expect(page.locator("tr.off")).toHaveCount(1);
  await expect
    .poll(async () => (await (await request.get(christmas, { headers })).json()).active)
    .toBe(false);

  await page.reload();
  await page.getByRole("switch", { name: "Christmas active" }).click();
  await expect(page.locator("tr.off")).toHaveCount(0);
  await expect
    .poll(async () => (await (await request.get(christmas, { headers })).json()).active)
    .toBe(true);
  const after = await (await request.get(christmas, { headers })).json();
  expect({ ...after, modifiedAt: 0 }).toEqual({ ...saved, active: true, modifiedAt: 0 });
});
