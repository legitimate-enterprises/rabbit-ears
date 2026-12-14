import { expect, test, type Page } from "@playwright/test";
import { api, password } from "../../../playwright/support";
import { admin, open, unique } from "./profiles-support";

const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

/** Adds an adult in a household of their own through the page, ending on their join code. */
async function addOwner(page: Page, who: string, home: string) {
  await region(page, "Profiles").getByRole("button", { name: "Add profile" }).click();
  const add = page.getByRole("dialog", { name: "Add profile" });
  await add.getByLabel("Household", { exact: true }).selectOption("new");
  await add.getByLabel("Household name").fill(home);
  await add.getByLabel("Name", { exact: true }).fill(who);
  await add.getByLabel("Email").fill(`${who.toLowerCase().replace(/\W/g, "")}@example.com`);
  await add.getByRole("button", { name: "Add profile" }).click();
  const ready = page.getByRole("dialog", { name: `${who}’s account is ready` });
  await expect(ready).toBeVisible();
  const code = (await ready.locator(".code").textContent())!;
  expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  await expect(ready.getByLabel("Join link")).toHaveValue(new RegExp(`/join/${code}$`));
  await ready.getByRole("button", { name: "Done" }).click();
  return code;
}

test("an admin adds an adult in a new household, who then joins with the code", async ({
  page,
  request,
}) => {
  await admin(request);
  const who = unique("Helga");
  const home = unique("Helga's");
  await open(page, "households", "Households");
  const code = await addOwner(page, who, home);

  // Until they join the profile waits under Awaiting sign-in, and its household is listed.
  const waiting = region(page, "Awaiting sign-in").getByRole("row", { name: new RegExp(who) });
  await expect(waiting).toBeVisible();
  await expect(
    region(page, "Households").getByRole("row", { name: new RegExp(home) }),
  ).toBeVisible();
  await expect(region(page, "Profiles").getByRole("row", { name: new RegExp(who) })).toHaveCount(0);

  const joined = await request.post(`${api}/join/${code}`, {
    data: { name: who, password, deviceName: "Helga's laptop", platform: "web" },
  });
  expect(joined.ok()).toBeTruthy();
  await page.reload();
  await expect(region(page, "Awaiting sign-in")).toHaveCount(0);
  const profile = region(page, "Profiles").getByRole("row", { name: new RegExp(who) });
  await expect(profile).toContainText("Owner");
  await expect(region(page, "Devices").getByRole("row", { name: /Helga's laptop/ })).toBeVisible();
});

test("an admin copies an invitation again and revokes it", async ({ page, request }) => {
  await admin(request);
  const who = unique("Ivy");
  await open(page, "households", "Households");
  const code = await addOwner(page, who, unique("Ivy's"));
  const row = region(page, "Awaiting sign-in").getByRole("row", { name: new RegExp(who) });
  await row.getByRole("button", { name: "Copy link" }).click();
  const again = page.getByRole("dialog", { name: `${who}’s account is ready` });
  await expect(again.locator(".code")).toHaveText(code);
  await again.getByRole("button", { name: "Done" }).click();

  await row.getByRole("button", { name: "Revoke" }).click();
  await page
    .getByRole("dialog", { name: "Are you sure?" })
    .getByRole("button", { name: "Yes" })
    .click();
  await expect(row).toHaveCount(0);
  const gone = await request.post(`${api}/join/${code}`, {
    data: { name: who, password, deviceName: "late", platform: "web" },
  });
  expect(gone.ok()).toBeFalsy();
});

test("an admin adds a kid, edits it, and deletes it", async ({ page, request }) => {
  await admin(request);
  const kid = unique("Pip");
  await open(page, "households", "Households");
  await region(page, "Profiles").getByRole("button", { name: "Add profile" }).click();
  const add = page.getByRole("dialog", { name: "Add profile" });
  await add.getByLabel("Kind").selectOption("kid");
  await add.getByLabel("Name", { exact: true }).fill(kid);
  await add.getByLabel("Birthday").fill("2018-05-01");
  // The ceilings follow the birthday, as the clients' do.
  await expect(add.getByLabel("Max movie rating")).not.toHaveValue("");
  await add.getByRole("button", { name: "Add profile" }).click();
  const row = region(page, "Profiles").getByRole("row", { name: new RegExp(kid) });
  await expect(row).toContainText("Kid");

  await row.getByRole("button", { name: "Edit" }).click();
  const sheet = page.getByRole("dialog", { name: `Edit ${kid}` });
  await sheet.getByLabel("Name").fill(`${kid} Jr`);
  await sheet.getByLabel("Filter").selectOption("Allow list");
  await expect(sheet.getByLabel("Max movie rating")).toBeHidden();
  await sheet.getByRole("button", { name: "Save" }).click();
  const renamed = region(page, "Profiles").getByRole("row", { name: new RegExp(`${kid} Jr`) });
  await expect(renamed).toContainText("Allow list");

  await renamed.getByRole("button", { name: "Edit" }).click();
  await page
    .getByRole("dialog", { name: `Edit ${kid} Jr` })
    .getByRole("button", { name: "Delete" })
    .click();
  const sure = page.getByRole("dialog", { name: "Are you sure?" });
  await expect(sure.getByText(`This permanently deletes ${kid} Jr’s:`)).toBeVisible();
  await sure.getByRole("button", { name: "Yes" }).click();
  await expect(renamed).toHaveCount(0);
});

test("an admin signs an adult out everywhere and resets their password", async ({
  page,
  request,
}) => {
  await admin(request);
  const who = unique("Jun");
  await open(page, "households", "Households");
  const code = await addOwner(page, who, unique("Jun's"));
  const login = `${who.toLowerCase().replace(/\W/g, "")}@example.com`;
  const joined = await request.post(`${api}/join/${code}`, {
    data: { name: who, password, deviceName: "Phone", platform: "ios" },
  });
  expect(joined.ok()).toBeTruthy();
  const token = { Authorization: `Bearer ${(await joined.json()).token}` };
  await page.reload();
  const profile = region(page, "Profiles").getByRole("row", { name: new RegExp(who) });

  await profile.getByRole("button", { name: "Edit" }).click();
  const sheet = page.getByRole("dialog", { name: `Edit ${who}` });
  await sheet.getByRole("button", { name: "Sign out everywhere" }).click();
  await page
    .getByRole("dialog", { name: "Are you sure?" })
    .getByRole("button", { name: "Yes" })
    .click();
  await expect(sheet).toBeHidden();
  expect((await request.get(`${api}/me`, { headers: token })).status()).toBe(401);

  await profile.getByRole("button", { name: "Edit" }).click();
  await sheet.getByRole("button", { name: "Reset password" }).click();
  await page
    .getByRole("dialog", { name: "Are you sure?" })
    .getByRole("button", { name: "Yes" })
    .click();
  const temp = page.getByRole("dialog", { name: `${who}’s temporary password` });
  const secret = (await temp.locator(".code").textContent())!;
  expect(secret).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
  await temp.getByRole("button", { name: "Done" }).click();
  const signedIn = await request.post(`${api}/auth/sign-in`, {
    data: { email: login, password: secret, deviceName: "new phone", platform: "ios" },
  });
  expect(signedIn.ok()).toBeTruthy();
});

test("an admin adds an existing profile to another household and removes it again", async ({
  page,
  request,
}) => {
  await admin(request);
  const [a, b] = [unique("Ann"), unique("Ben")];
  const [homeA, homeB] = [unique("Ann's"), unique("Ben's")];
  await open(page, "households", "Households");
  const codes = [await addOwner(page, a, homeA), await addOwner(page, b, homeB)];
  for (const [i, code] of codes.entries()) {
    const joined = await request.post(`${api}/join/${code}`, {
      data: { name: [a, b][i], password, deviceName: `Tablet ${i}`, platform: "web" },
    });
    expect(joined.ok()).toBeTruthy();
  }
  await page.reload();
  await region(page, "Households")
    .getByRole("row", { name: new RegExp(homeB) })
    .getByRole("button", { name: "Add existing profile…" })
    .click();
  const add = page.getByRole("dialog", { name: `Add an existing profile to ${homeB}` });
  await add.getByLabel("Profile").selectOption({ label: a });
  await add.getByRole("button", { name: "Add" }).click();
  const row = region(page, "Profiles").getByRole("row", { name: new RegExp(a) });
  await expect(row).toContainText(homeB);

  await row.getByRole("button", { name: "Edit" }).click();
  const sheet = page.getByRole("dialog", { name: `Edit ${a}` });
  const membership = sheet.locator(".row").filter({ hasText: homeB });
  await expect(sheet.locator(".row").filter({ hasText: homeA })).toContainText("Owner");
  await membership.getByRole("button", { name: "Remove from household" }).click();
  await page
    .getByRole("dialog", { name: "Are you sure?" })
    .getByRole("button", { name: "Yes" })
    .click();
  await expect(sheet).toBeHidden();
  await expect(row).not.toContainText(homeB);
});

test("an admin moves a kid to another household and makes another kid an adult", async ({
  page,
  request,
}) => {
  await admin(request);
  const home = unique("Dee's");
  const [mover, grown] = [unique("Moe"), unique("Gus")];
  await open(page, "households", "Households");
  await addOwner(page, unique("Dee"), home);
  for (const kid of [mover, grown]) {
    await region(page, "Profiles").getByRole("button", { name: "Add profile" }).click();
    const add = page.getByRole("dialog", { name: "Add profile" });
    await add.getByLabel("Kind").selectOption("kid");
    await add.getByLabel("Name", { exact: true }).fill(kid);
    await add.getByLabel("Birthday").fill("2016-03-04");
    await add.getByRole("button", { name: "Add profile" }).click();
    await expect(
      region(page, "Profiles").getByRole("row", { name: new RegExp(kid) }),
    ).toBeVisible();
  }

  await region(page, "Profiles")
    .getByRole("row", { name: new RegExp(mover) })
    .getByRole("button", { name: "Edit" })
    .click();
  await page
    .getByRole("dialog", { name: `Edit ${mover}` })
    .getByRole("button", { name: "Move…" })
    .click();
  const move = page.getByRole("dialog", { name: `Move ${mover}` });
  await move.getByLabel("Household").selectOption({ label: home });
  await expect(move.getByText(`Move ${mover} to ${home}.`)).toBeVisible();
  await move.getByRole("button", { name: "Move" }).click();
  await expect(
    region(page, "Profiles").getByRole("row", { name: new RegExp(mover) }),
  ).toContainText(home);

  await region(page, "Profiles")
    .getByRole("row", { name: new RegExp(grown) })
    .getByRole("button", { name: "Edit" })
    .click();
  await page
    .getByRole("dialog", { name: `Edit ${grown}` })
    .getByRole("button", { name: "Make adult…" })
    .click();
  const make = page.getByRole("dialog", { name: `Make ${grown} an adult?` });
  await expect(make.getByText("This can’t be undone.")).toBeVisible();
  await make.getByLabel("Email").fill(`${grown.toLowerCase().replace(/\W/g, "")}@example.com`);
  await make.getByRole("button", { name: "Make adult" }).click();
  await expect(page.getByRole("dialog", { name: `${grown}’s account is ready` })).toBeVisible();
});

test("an admin renames a household and deletes one", async ({ page, request }) => {
  await admin(request);
  const home = unique("Throwaway");
  await open(page, "households", "Households");
  await addOwner(page, unique("Lou"), home);
  const row = region(page, "Households").getByRole("row", { name: new RegExp(home) });
  await row.getByRole("button", { name: "Edit" }).click();
  const sheet = page.getByRole("dialog", { name: `Edit ${home}` });
  await sheet.getByLabel("Name").fill(`${home} Co`);
  await sheet.getByRole("button", { name: "Save" }).click();
  const renamed = region(page, "Households").getByRole("row", { name: new RegExp(`${home} Co`) });
  await expect(renamed).toBeVisible();

  await renamed.getByRole("button", { name: "Edit" }).click();
  await page
    .getByRole("dialog", { name: `Edit ${home} Co` })
    .getByRole("button", { name: "Delete" })
    .click();
  await page
    .getByRole("dialog", { name: "Are you sure?" })
    .getByRole("button", { name: "Yes" })
    .click();
  await expect(renamed).toHaveCount(0);
});

test("an admin sees this browser among the devices and revokes another", async ({
  page,
  request,
}) => {
  await admin(request);
  const name = unique("Second screen");
  const second = await request.post(`${api}/auth/sign-in`, {
    data: {
      email: "ada@example.com",
      password,
      deviceName: name,
      platform: "roku",
      model: "Ultra",
    },
  });
  expect(second.ok()).toBeTruthy();
  const token = (await second.json()).token;
  await open(page, "households", "Households");
  const devices = region(page, "Devices");
  await expect(devices.getByText("This browser")).toBeVisible();
  const row = devices.getByRole("row", { name: new RegExp(name) });
  await expect(row).toContainText("Roku");
  await row.getByRole("button", { name: "Revoke" }).click();
  await page
    .getByRole("dialog", { name: "Are you sure?" })
    .getByRole("button", { name: "Yes" })
    .click();
  await expect(row).toHaveCount(0);
  expect(
    (await request.get(`${api}/me`, { headers: { Authorization: `Bearer ${token}` } })).status(),
  ).toBe(401);
  // This browser stays signed in.
  await expect(devices.getByText("This browser")).toBeVisible();
});
