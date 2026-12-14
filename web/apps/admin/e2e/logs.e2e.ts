import { expect, test } from "@playwright/test";
import { api, email, password, seed } from "../../../playwright/support";

test("an error the admin did not catch reaches Logs as a client's", async ({ page, request }) => {
  const headers = await seed(request);
  await page.goto("/admin/dashboard");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  const message = `Uncaught e2e error ${Date.now()}`;
  await page.evaluate((m) => setTimeout(() => Promise.reject(new Error(m))), message);
  // The report rides on the next request that succeeds.
  await page.getByRole("link", { name: "Tasks" }).click();
  await expect
    .poll(async () => {
      const res = await request.get(`${api}/logs?source=client&q=${encodeURIComponent(message)}`, {
        headers,
      });
      return (await res.json()).items.map(
        (e: { client?: { platform: string } }) => e.client?.platform,
      );
    })
    .toEqual(["web"]);

  await page.getByRole("link", { name: "Logs" }).click();
  await page.getByLabel("Source").selectOption("client");
  await page.getByLabel("Platform").selectOption("web");
  const row = page.getByRole("row", { name: new RegExp(message) });
  await expect(row).toContainText("Web app");
  await row.getByRole("button", { name: "Show details" }).click();
  await expect(page.locator("tr.detail")).toContainText("In unhandled");
  await expect(page.locator("tr.detail")).toContainText("Profile: Ada");
});
