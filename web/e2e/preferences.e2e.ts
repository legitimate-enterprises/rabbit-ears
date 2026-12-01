import { expect, test } from "@playwright/test";
import { api, seed, seedAdult, signIn } from "./support";

test("an adult opens Preferences from the profile menu, changes two sections, and old links land there", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const ida = { name: "Ida", email: "ida@example.com" };
  await seedAdult(request, headers, ida);
  await signIn(page, { email: ida.email, profile: "Ida" });
  const mine = async () => {
    const me = await (await request.get(`${api}/me`, { headers })).json();
    return me.profiles.find((p: { name: string }) => p.name === "Ida");
  };

  await page.getByRole("button", { name: "Ida" }).click();
  await page.getByRole("menuitem", { name: "Preferences" }).click();
  await expect(page).toHaveURL(/#\/preferences$/);
  const sections = page.getByRole("navigation", { name: "Preferences sections" });
  await expect(sections.getByRole("link", { name: "Browsing" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByRole("heading", { name: "Browsing", level: 2 })).toBeVisible();
  await page.getByRole("switch", { name: "Hide kids' content" }).check();
  await expect.poll(async () => (await mine()).hideKidsContent).toBe(true);

  await sections.getByRole("link", { name: "Playback" }).click();
  await expect(page).toHaveURL(/#\/preferences\/playback$/);
  await expect(page.getByRole("heading", { name: "Playback", level: 2 })).toBeFocused();
  await page.getByLabel("Skip forward").selectOption("30");
  await expect.poll(async () => (await mine()).skipForwardSeconds).toBe(30);

  await page.evaluate(() => (location.hash = "#/password"));
  await expect(page).toHaveURL(/#\/preferences\/account\/password$/);
  await expect(page.getByRole("heading", { name: "Change password", level: 2 })).toBeVisible();
  await expect(page.getByRole("link", { name: "Account" }).first()).toBeVisible();

  // At phone width the list and a section each show alone.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => (location.hash = "#/preferences"));
  await expect(sections).toBeVisible();
  await expect(page.getByRole("heading", { name: "Browsing", level: 2 })).toBeHidden();
  await sections.getByRole("link", { name: "Playback" }).click();
  await expect(sections).toBeHidden();
  await expect(page.getByLabel("Skip forward")).toHaveValue("30");
  await page.getByRole("link", { name: "Preferences" }).click();
  await expect(sections).toBeVisible();
});
