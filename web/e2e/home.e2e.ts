import { expect, test } from "@playwright/test";
import { seed, seedAdult, signIn } from "./support";

test("an adult hides and moves Home's rows from Preferences by keyboard", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const hal = { name: "Hal", email: "hal@example.com" };
  await seedAdult(request, headers, hal);
  await signIn(page, { email: hal.email, profile: "Hal" });
  await expect(page.getByRole("region", { name: "Recently added" })).toBeVisible();

  await page.evaluate(() => (location.hash = "#/preferences"));
  const rows = page.getByRole("list", { name: "Home rows" });
  await expect(rows.getByRole("listitem")).toHaveText([
    "Next up",
    "On now",
    "Occasions",
    "Recently added",
    "New from your channels",
  ]);
  await expect(rows).not.toContainText("Resume");
  const up = rows.getByRole("button", { name: "Move Recently added up" });
  await up.focus();
  await page.keyboard.press("Enter");
  await expect(rows.getByRole("listitem").nth(2)).toHaveText("Recently added");
  await expect(up).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(rows.getByRole("listitem").nth(1)).toHaveText("Recently added");
  const shown = rows.getByRole("switch", { name: "Recently added" });
  await shown.focus();
  await page.keyboard.press("Space");
  await expect(shown).not.toBeChecked();
  await expect(shown).toBeFocused();

  // Saved for the profile: a fresh load shows the same, and Home leaves the row out.
  await page.reload();
  await expect(rows.getByRole("listitem")).toHaveText([
    "Next up",
    "Recently added",
    "On now",
    "Occasions",
    "New from your channels",
  ]);
  await expect(rows.getByRole("switch", { name: "Recently added" })).not.toBeChecked();
  const home = page.waitForResponse((r) => r.url().includes("/home?"));
  await page.evaluate(() => (location.hash = "#/"));
  await home;
  await expect(page.getByRole("heading", { name: "Preferences" })).toBeHidden();
  await expect(page.getByRole("region", { name: "Recently added" })).toHaveCount(0);
});
