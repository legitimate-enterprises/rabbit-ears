import { expect, test } from "@playwright/test";
import {
  api,
  email,
  nextFromElsewhere,
  password,
  quiet,
  seed,
  signIn,
} from "../../../playwright/support";
import { provider } from "../../../playwright/sso-provider";

test.beforeEach(({ page }) => page.addInitScript(quiet));

test("an adult signs in, picks a profile, and finds the sections and the admin app", async ({
  page,
  request,
}) => {
  await seed(request);
  await signIn(page);
  expect(new URL(page.url()).pathname).toBe("/");
  const nav = page.getByRole("navigation", { name: "Library" });
  await nav.getByRole("link", { name: "Movies" }).click();
  await expect(page).toHaveURL(/\/movies$/);
  await expect(nav.getByRole("link", { name: "Movies" })).toHaveAttribute("aria-current", "page");

  await page.getByRole("button", { name: /Ada/ }).click();
  await page.getByRole("menuitem", { name: "Admin" }).click();
  await expect(page.getByRole("navigation", { name: "Admin" })).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/dashboard$/);
});

test("an address from before path routing opens where it now is", async ({ page, request }) => {
  await seed(request);
  await signIn(page);
  const at = () => {
    const u = new URL(page.url());
    return u.pathname + u.hash;
  };
  // Loaded, and followed while the app is open.
  await page.goto("/stations#/movies");
  await expect.poll(at).toBe("/movies");
  await page.goto("/#/admin/sso");
  await expect.poll(at).toBe("/admin/sso");
  await expect(page.getByRole("heading", { name: "Single sign-on" })).toBeVisible();
});

test("a wrong password is refused, and signing out returns to sign in", async ({
  page,
  request,
}) => {
  await seed(request);
  await page.goto("/");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(`${password}!`);
  await nextFromElsewhere(page, /\/auth\/sign-in$/);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toHaveText("Email or password is wrong.");
  await signIn(page);
  await page.getByRole("button", { name: /Ada/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in to Den" })).toBeVisible();
});

test("an adult signs in with a single sign-on provider", async ({ page, request }) => {
  const headers = await seed(request);
  const idp = await provider();
  const created = await request.post(`${api}/admin/sso-providers`, {
    headers,
    data: { name: "Keyhole", issuer: idp.issuer, clientId: "rabbit-ears", linksByEmail: true },
  });
  expect(created.ok()).toBeTruthy();
  const { id } = await created.json();
  try {
    await page.goto("/");
    await page.getByRole("link", { name: "Sign in with Keyhole" }).click();
    await expect(page.getByRole("heading", { name: "Who's watching?" })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/who");
  } finally {
    await request.delete(`${api}/admin/sso-providers/${id}`, { headers });
    idp.close();
  }
});
