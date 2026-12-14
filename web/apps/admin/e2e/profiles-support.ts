// What the households, settings and stations specs share: a server set up with an admin, and the
// admin signed in through the page.
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { api, email, password } from "../../../playwright/support";

export type Headers = { Authorization: string };

/** A name no earlier run on this server has used. */
export const unique = (base: string) => `${base} ${Date.now().toString(36)}`;

/** Sets the server up with an admin if it is not yet, and signs that admin in over the API. */
export async function admin(request: APIRequestContext): Promise<Headers> {
  const health = await (await request.get(`${api}/health`)).json();
  const body = { email, password, deviceName: "e2e", platform: "web" };
  const signed = health.setupRequired
    ? await request.post(`${api}/setup`, { data: { ...body, serverName: "Den", name: "Ada" } })
    : await request.post(`${api}/auth/sign-in`, { data: body });
  expect(signed.ok()).toBeTruthy();
  return { Authorization: `Bearer ${(await signed.json()).token}` };
}

/** Opens an admin page signed in as the admin, through the sign-in form. */
export async function open(page: Page, path: string, heading: string) {
  await page.goto(`/admin/${path}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: heading, level: 1 })).toBeVisible();
}
