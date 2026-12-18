import { expect, test, type Page } from "@playwright/test";
import { api } from "../../../playwright/support";
import { admin, open } from "./profiles-support";
import { PAIRING_CODE, startFakeExtension } from "./fake-extension";

// One extension is registered, used, then left unanswering; each test builds on the last.
test.describe.configure({ mode: "serial" });

let fake: Awaited<ReturnType<typeof startFakeExtension>>;
let stopped = false;
test.beforeAll(async () => void (fake = await startFakeExtension()));
// The server keeps the extension, which the specs after this one would find.
test.afterAll(async ({ playwright }) => {
  const ctx = await playwright.request.newContext({
    baseURL: test.info().project.use.baseURL,
  });
  try {
    const headers = await admin(ctx);
    const { items } = await (await ctx.get(`${api}/extensions`, { headers })).json();
    for (const x of items.filter((e: { slug: string }) => e.slug === "fake"))
      expect((await ctx.delete(`${api}/extensions/${x.id}`, { headers })).ok()).toBeTruthy();
  } finally {
    await ctx.dispose();
    if (!stopped) await fake.stop();
  }
});

const side = (page: Page) => page.getByRole("navigation", { name: "Admin" });

test("an admin registers an extension and its entry joins the sidebar", async ({
  page,
  request,
}) => {
  await admin(request);
  await open(page, "extensions", "Extensions");
  await page.getByRole("button", { name: "Add extension" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Extension URL").fill(fake.url);
  await dialog.getByRole("button", { name: "Preview" }).click();
  await expect(dialog.getByText("Fake Extension")).toBeVisible();
  await expect(dialog.getByRole("row", { name: /GET\s*\/libraries/ })).toBeVisible();
  await dialog.getByLabel("Pairing code").fill(PAIRING_CODE);
  await dialog.getByRole("button", { name: "Approve" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("row", { name: /Fake Extension/ })).toBeVisible();
  await expect(side(page).getByRole("link", { name: "Fake things" })).toBeVisible();
});

test("an extension's page is styled as an admin card and reaches its API as the admin", async ({
  page,
  request,
}) => {
  const headers = await admin(request);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  await open(page, "extensions", "Extensions");
  await side(page).getByRole("link", { name: "Fake things" }).click();
  await expect(page).toHaveURL(/\/admin\/x\/fake\/things$/);
  const card = page.locator("re-ext-fake .card");
  await expect(card.getByRole("heading", { name: "things" })).toBeVisible();
  await expect(card).toHaveCSS("border-radius", "10px");
  await card.getByRole("button", { name: "Ping" }).click();
  await expect(card.locator(".answer")).toHaveText(`Account ${me.account.id}`);
});

test("the same element is handed a new host as the address moves", async ({ page }) => {
  await open(page, "extensions", "Extensions");
  const h2 = page.locator("re-ext-fake .card h2");
  await page.goto("/admin/x/fake/things/3");
  await expect(h2).toHaveText("things/3");
  await page.evaluate(() => {
    (document.querySelector("re-ext-fake") as HTMLElement & { tag?: string }).tag = "same";
  });
  const same = () =>
    page.evaluate(
      () => (document.querySelector("re-ext-fake") as HTMLElement & { tag?: string }).tag,
    );
  // A click between two of the extension's entries.
  await side(page).getByRole("link", { name: "Fake other" }).click();
  await expect(h2).toHaveText("other");
  expect(await same()).toBe("same");
  // The extension moving itself.
  await page.locator("re-ext-fake").getByRole("button", { name: "Go" }).click();
  await expect(page).toHaveURL(/\/admin\/x\/fake\/things\/9$/);
  await expect(h2).toHaveText("things/9");
  expect(await same()).toBe("same");
});

test("extension page shows unavailable", async ({ page }) => {
  await fake.stop();
  stopped = true;
  await open(page, "extensions", "Extensions");
  await side(page).getByRole("link", { name: "Fake things" }).click();
  await expect(page.getByText("This extension is not answering")).toBeVisible();
});
