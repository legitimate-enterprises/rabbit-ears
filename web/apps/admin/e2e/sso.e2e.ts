import { expect, test } from "@playwright/test";
import { email, password, seed } from "../../../playwright/support";
import { provider } from "../../../playwright/sso-provider";

test("an admin adds a provider, turns it off and on, signs in with it, and deletes it", async ({
  page,
  request,
}) => {
  await seed(request);
  const idp = await provider();
  try {
    await page.goto("/admin/sso");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Single sign-on" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Callback URL" })).toHaveValue(
      /\/api\/v2\/auth\/sso\/callback$/,
    );

    await page.getByRole("button", { name: "Add provider" }).click();
    const add = page.getByRole("dialog", { name: "Add provider" });
    await add.getByLabel("Name").fill("Keyhole");
    await add.getByLabel("Issuer URL").fill(idp.issuer);
    await add.getByLabel("Client ID").fill("rabbit-ears");
    await add.getByLabel("Accounts from this provider are mine to control").check();
    await add.getByRole("button", { name: "Add provider" }).click();
    await expect(add).toBeHidden();
    const row = page.getByRole("row", { name: /Keyhole/ });
    await expect(row.getByText("By email")).toBeVisible();

    const sw = row.getByRole("switch", { name: "Enabled: Keyhole" });
    await sw.click();
    await expect(sw).not.toBeChecked();
    await page.reload();
    await expect(sw).not.toBeChecked();
    await sw.click();
    await expect(sw).toBeChecked();

    // Signed out and back in by the provider, the admin returns to the page it began on.
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByRole("link", { name: "Sign in with Keyhole" }).click();
    await expect(page.getByRole("heading", { name: "Single sign-on" })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/admin/sso");

    await row.getByRole("button", { name: "Edit" }).click();
    const sheet = page.getByRole("dialog", { name: "Edit Keyhole" });
    await sheet.getByRole("button", { name: "Delete" }).click();
    await page
      .getByRole("dialog", { name: "Are you sure?" })
      .getByRole("button", { name: "Yes" })
      .click();
    await expect(row).toHaveCount(0);
    await expect(page.getByText("No providers yet.")).toBeVisible();
  } finally {
    idp.close();
  }
});
