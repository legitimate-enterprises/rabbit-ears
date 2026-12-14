// Runs first on the fresh server: nothing here may seed it through the API.
import { expect, test } from "@playwright/test";
import { api, email, fixtures, password } from "../../../playwright/support";

test("first run through the admin UI, then a library is added, scanned, edited and deleted", async ({
  page,
  request,
}) => {
  const health = await (await request.get(`${api}/health`)).json();
  expect(health.setupRequired).toBe(true);

  await page.goto("/admin/");
  await expect(page.getByRole("heading", { name: "Create the admin account" })).toBeVisible();
  const create = page.getByRole("button", { name: "Create admin account" });
  await page.getByLabel("Name", { exact: true }).fill("Ada");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password").fill("not the same");
  await expect(page.getByText("Passwords do not match.")).toBeVisible();
  await expect(create).toBeDisabled();
  await page.getByLabel("Confirm password").fill(password);
  await create.click();

  await expect(page.getByRole("heading", { name: "Name your server" })).toBeVisible();
  await page.getByLabel("Server name").fill("Den");
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page.getByRole("heading", { name: "Add a library" })).toBeVisible();
  await page.getByLabel("Folder path").fill(fixtures);
  await page.getByRole("button", { name: "Add library" }).click();
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  expect((await (await request.get(`${api}/health`)).json()).setupRequired).toBe(false);

  await page.getByRole("link", { name: "Libraries" }).click();
  const card = page.getByRole("region", { name: "Movies library" });
  await expect(card.getByText(fixtures)).toBeVisible();
  // The scan task appears on the runner's next tick.
  const scan = card.getByRole("button", { name: "Scan now" });
  await expect(async () => {
    await page.reload();
    await expect(scan).toBeEnabled({ timeout: 500 });
  }).toPass({ timeout: 40_000 });
  await scan.click();

  await page.getByRole("link", { name: "Tasks" }).click();
  await expect(page.getByRole("row", { name: /Scan Movies/ }).getByText("OK")).toBeVisible({
    timeout: 60_000,
  });

  await page.goto("/admin/libraries");
  await card.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Folder path").fill(`${fixtures}/elsewhere`);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(card.getByText(`${fixtures}/elsewhere`)).toBeVisible();

  await card.getByRole("button", { name: "Edit" }).click();
  const edit = page.getByRole("dialog", { name: "Edit library" });
  await edit.getByRole("button", { name: "Delete library" }).click();
  const sure = page.getByRole("dialog", { name: "Are you sure?" });
  await expect(sure.getByText("stay on disk")).toBeVisible();
  await sure.getByRole("button", { name: "Yes" }).click();
  await expect(page.getByText("No libraries yet.")).toBeVisible();
});
