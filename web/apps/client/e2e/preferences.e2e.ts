import { expect, test } from "@playwright/test";
import {
  api,
  fromElsewhere,
  nextFromElsewhere,
  password,
  seed,
  seedAdult,
  signIn,
} from "../../../playwright/support";

test("an adult opens Preferences from the profile menu, changes two sections, and old links land there", async ({
  page,
  request,
}, info) => {
  const headers = await seed(request);
  const ida = { name: `Ida ${info.project.name}`, email: `ida-${info.project.name}@example.com` };
  await seedAdult(request, headers, ida);
  await signIn(page, { email: ida.email, profile: ida.name });
  const mine = async () => {
    const me = await (await request.get(`${api}/me`, { headers })).json();
    return me.profiles.find((p: { name: string }) => p.name === ida.name);
  };

  await page.getByRole("button", { name: ida.name }).click();
  await page.getByRole("menuitem", { name: "Preferences" }).click();
  await expect(page).toHaveURL(/\/preferences$/);
  const sections = page.getByRole("navigation", { name: "Preferences sections" });
  await expect(sections.getByRole("link", { name: "Browsing" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByRole("heading", { name: "Browsing", level: 2 })).toBeVisible();
  await page.getByRole("switch", { name: "Hide kids' content" }).check();
  await expect.poll(async () => (await mine()).hideKidsContent).toBe(true);

  await sections.getByRole("link", { name: "Playback" }).click();
  await expect(page).toHaveURL(/\/preferences\/playback$/);
  await expect(page.getByRole("heading", { name: "Playback", level: 2 })).toBeFocused();
  await page.getByLabel("Skip forward").selectOption("30");
  await expect.poll(async () => (await mine()).skipForwardSeconds).toBe(30);

  await page.goto("/password");
  await expect(page).toHaveURL(/\/preferences\/account\/password$/);
  await expect(page.getByRole("heading", { name: "Change password", level: 2 })).toBeVisible();
  await expect(page.getByRole("link", { name: "Account" }).first()).toBeVisible();

  // At phone width the list and a section each show alone.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/preferences");
  await expect(sections).toBeVisible();
  await expect(page.getByRole("heading", { name: "Browsing", level: 2 })).toBeHidden();
  await sections.getByRole("link", { name: "Playback" }).click();
  await expect(sections).toBeHidden();
  await expect(page.getByLabel("Skip forward")).toHaveValue("30");
  await page.getByRole("link", { name: "Preferences" }).click();
  await expect(sections).toBeVisible();
});

test("skip back becomes the profile's own amount, and skip forward stays as it was", async ({
  page,
  request,
}) => {
  const headers = await seed(request);
  const me = await (await request.get(`${api}/me`, { headers })).json();
  await signIn(page);
  await page.goto("/preferences/playback");
  await page.getByLabel("Skip back").selectOption("20");
  await expect
    .poll(async () => (await (await request.get(`${api}/me`, { headers })).json()).profiles)
    .toContainEqual(
      expect.objectContaining({ id: me.account.id, skipForwardSeconds: 10, skipBackSeconds: 20 }),
    );
});

test("an adult hides and moves Home's rows from Preferences by keyboard", async ({
  page,
  request,
}, info) => {
  const headers = await seed(request);
  const hal = { name: `Hal ${info.project.name}`, email: `hal-${info.project.name}@example.com` };
  await seedAdult(request, headers, hal);
  await signIn(page, { email: hal.email, profile: hal.name });

  await page.goto("/preferences");
  const rows = page.getByRole("list", { name: "Home rows" });
  await expect(rows.getByRole("listitem")).toHaveText([
    "Next up",
    "On now",
    "Occasions",
    "Recently added",
    "New from your channels",
  ]);
  await expect(rows).not.toContainText("Continue watching");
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

  // Saved for the profile: a fresh load shows the same.
  await page.goto("/preferences");
  await expect(rows.getByRole("listitem")).toHaveText([
    "Next up",
    "Recently added",
    "On now",
    "Occasions",
    "New from your channels",
  ]);
  await expect(rows.getByRole("switch", { name: "Recently added" })).not.toBeChecked();
});

test("Home leaves out a row Preferences hid, reached from there or on a fresh load", async ({
  page,
  request,
}, info) => {
  const headers = await seed(request);
  const una = { name: `Una ${info.project.name}`, email: `una-${info.project.name}@example.com` };
  await seedAdult(request, headers, una);
  await signIn(page, { email: una.email, profile: una.name });
  await expect(page.getByRole("region", { name: "Recently added" })).toBeVisible();

  await page.goto("/preferences");
  const shown = page
    .getByRole("list", { name: "Home rows" })
    .getByRole("switch", { name: "Recently added" });
  await shown.uncheck();
  await expect(shown).not.toBeChecked();
  await page
    .getByRole("navigation", { name: "Library" })
    .getByRole("link", { name: "Home" })
    .click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Preferences" })).toBeHidden();
  await expect(page.getByRole("region", { name: "Resume" }).or(page.locator("main"))).toBeVisible();
  await expect(page.getByRole("region", { name: "Recently added" })).toHaveCount(0);

  const home = page.waitForResponse((r) => r.url().includes("/home?"));
  await page.goto("/");
  await home;
  await expect(page.getByRole("region", { name: "Recently added" })).toHaveCount(0);
});

test("an adult deletes their own account and every device of theirs signs out", async ({
  page,
  browser,
  request,
}) => {
  const headers = await seed(request);
  const gil = { name: "Gil", email: "gil@example.com" };
  await seedAdult(request, headers, gil);
  const second = await browser.newContext();
  const other = await second.newPage();
  try {
    await signIn(page, { email: gil.email, profile: "Gil" });
    await signIn(other, { email: gil.email, profile: "Gil" });
    await expect(other.getByRole("button", { name: "Gil" })).toBeVisible();

    await page.goto("/preferences/account");
    await page.getByRole("button", { name: "Delete account…" }).click();
    const ask = page.getByRole("dialog", { name: "Delete your account?" });
    await expect(ask).toContainText("It cannot be undone. The household stays as it is.");
    await ask.getByLabel("Password").fill("not the password");
    await nextFromElsewhere(
      page,
      (u) => u.pathname.startsWith(api) && u.pathname.endsWith("/me/deletion"),
    );
    await ask.getByRole("button", { name: "Delete account" }).click();
    await expect(ask.getByRole("alert")).toHaveText("The password is wrong.");
    await ask.getByLabel("Password").fill(password);
    await ask.getByRole("button", { name: "Delete account" }).click();

    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    // The other device hears it on its held poll, with no reload.
    await expect(other.getByRole("button", { name: "Sign in" })).toBeVisible({ timeout: 20_000 });
    const back = await request.post(`${api}/auth/sign-in`, {
      headers: fromElsewhere(),
      data: { email: gil.email, password, deviceName: "e2e", platform: "web" },
    });
    expect(back.status()).toBe(401);
    const left = await (await request.get(`${api}/profiles`, { headers })).json();
    expect(left.items.map((p: { name: string }) => p.name)).not.toContain("Gil");
  } finally {
    await second.close();
  }
});

test("a kid's Preferences hold only their own playback", async ({ page, request }, info) => {
  const headers = await seed(request);
  const kit = `Kit ${info.project.name}`;
  const kid = await request.post(`${api}/profiles`, {
    headers,
    data: { name: kit, birthday: "2017-03-03", filterMode: "ratings" },
  });
  expect(kid.ok()).toBeTruthy();
  await signIn(page, { email: "ada@example.com", profile: kit });
  await page.goto("/preferences/friends");
  await expect(page).toHaveURL(/\/preferences\/playback$/);
  const sections = page.getByRole("navigation", { name: "Preferences sections" });
  await expect(sections.getByRole("link")).toHaveText(["Playback"]);
  await expect(page.getByRole("heading", { name: "Playback", level: 2 })).toBeVisible();
});
