import { expect, test } from "@playwright/test";
import { seed, signIn } from "./support";

test("a poster's checkbox starts selecting, modifier clicks pick while selecting, and tiles stay links otherwise", async ({
  page,
  request,
}) => {
  await seed(request);
  await signIn(page);
  await page
    .getByRole("navigation", { name: "Library" })
    .getByRole("link", { name: "Movies" })
    .click();
  const posters = page.locator(".grid a.poster");
  await expect(posters.nth(1)).toBeVisible();
  const select = page.locator("header.top").getByRole("button", { name: "Select" });
  const bar = page.getByRole("toolbar", { name: "Selection" });
  const picked = (i: number) => expect(posters.nth(i)).toHaveAttribute("aria-selected", "true");
  const unpicked = (i: number) => expect(posters.nth(i)).toHaveAttribute("aria-selected", "false");

  const tab = page.context().waitForEvent("page");
  await posters.first().click({ modifiers: ["ControlOrMeta"] });
  await (await tab).close();
  await expect(bar).toBeHidden();

  const box = page.locator(".grid .selbox").nth(1);
  await expect(box).toHaveCSS("opacity", "0");
  await posters.nth(1).hover();
  await expect(box).toHaveCSS("opacity", "1");
  await box.click();
  await expect(select).toBeHidden();
  await expect(bar).toBeVisible();
  await picked(1);

  let opened = 0;
  page.context().on("page", () => opened++);
  await posters.first().click({ modifiers: ["ControlOrMeta"] });
  await picked(0);
  await posters.nth(1).click();
  await unpicked(1);
  await posters.first().click({ modifiers: ["Shift"] });
  await picked(0);
  await picked(1);
  await expect(bar.getByRole("status")).toHaveText("2 selected");
  expect(await page.evaluate(() => getSelection()?.toString())).toBe("");
  expect(opened).toBe(0);
  expect(page.url()).toContain("#/movies");

  await page.keyboard.press("Escape");
  await expect(bar).toBeHidden();
  await expect(select).toBeVisible();
});
