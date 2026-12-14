import { expect, test, type APIRequestContext } from "@playwright/test";
import { api, password, seed, signIn } from "../../../playwright/support";

type Headers = { Authorization: string };

/** An adult the admin adds, who joins with their code into a household of their own. */
async function joined(request: APIRequestContext, headers: Headers, base: string, tag: string) {
  // One server serves every browser project in turn, so each project's people are its own.
  const name = `${base} ${tag}`;
  const email = `${base.toLowerCase()}-${tag}@example.com`;
  const made = await request.post(`${api}/accounts`, {
    headers,
    data: { kind: "adult", name, email, isAdmin: false },
  });
  expect(made.ok()).toBeTruthy();
  const acct = await made.json();
  const code = await (
    await request.post(`${api}/join-codes`, {
      headers,
      data: { accountId: acct.id, expiresInDays: 7 },
    })
  ).json();
  const join = await request.post(`${api}/join/${code.code}`, {
    data: { name, password, deviceName: "e2e", platform: "web" },
  });
  expect(join.ok()).toBeTruthy();
  return { name, email, headers: { Authorization: `Bearer ${(await join.json()).token}` } };
}

test("an adult shares a kid by email and the other adult accepts it", async ({
  browser,
  request,
}, info) => {
  const headers = await seed(request);
  const nora = await joined(request, headers, "Nora", info.project.name);
  const marcus = await joined(request, headers, "Marcus", info.project.name);
  const pip = `Pip ${info.project.name}`;
  const kid = await request.post(`${api}/profiles`, {
    headers: nora.headers,
    data: { name: pip, birthday: "2018-04-02", filterMode: "ratings" },
  });
  expect(kid.ok()).toBeTruthy();

  const offerer = await browser.newContext();
  const accepter = await browser.newContext();
  try {
    const offering = await offerer.newPage();
    await signIn(offering, { email: nora.email, profile: nora.name });
    await offering.getByRole("button", { name: nora.name }).click();
    await offering.getByRole("menuitem", { name: "Preferences" }).click();
    await offering.getByRole("link", { name: "Household" }).click();
    await offering.getByRole("button", { name: "Share a Profile…" }).click();
    const sheet = offering.getByRole("dialog", { name: "Share a Profile" });
    await sheet.getByLabel("Profile").selectOption({ label: pip });
    await expect(sheet.getByRole("button", { name: "Send Offer" })).toBeDisabled();
    await sheet.getByLabel("Email").fill(marcus.email);
    await sheet.getByRole("button", { name: "Send Offer" }).click();
    const sent = offering
      .getByRole("list", { name: "Pending offers" })
      .getByRole("listitem")
      .filter({ hasText: marcus.email });
    await expect(sent).toBeVisible();

    const accepting = await accepter.newPage();
    await signIn(accepting, { email: marcus.email, profile: marcus.name });
    await accepting.getByRole("button", { name: marcus.name }).click();
    await accepting.getByRole("menuitem", { name: "Preferences" }).click();
    await accepting.getByRole("link", { name: "Household" }).click();
    await expect(
      accepting.getByText(`${nora.name} offers to share ${pip} with your household`),
    ).toBeVisible();
    await accepting.getByRole("button", { name: "Accept" }).click();
    await expect(accepting.getByText("In 2 households")).toBeVisible();
    await accepting.goto("/who");
    await expect(accepting.getByRole("link", { name: pip })).toBeVisible();
    // The offering household hears the offer go, with no reload.
    await expect(sent).toBeHidden({ timeout: 20_000 });
  } finally {
    await offerer.close();
    await accepter.close();
  }
});

test("a household never shows another's people, only an offer's sender and the profile offered", async ({
  browser,
  request,
}, info) => {
  const headers = await seed(request);
  const vera = await joined(request, headers, "Vera", info.project.name);
  const walt = await joined(request, headers, "Walt", info.project.name);
  const quin = `Quin ${info.project.name}`;
  const kid = await request.post(`${api}/profiles`, {
    headers: vera.headers,
    data: { name: quin, birthday: "2018-04-02", filterMode: "ratings" },
  });
  expect(kid.ok()).toBeTruthy();
  const offered = await request.post(`${api}/household/offers`, {
    headers: vera.headers,
    data: { profileId: (await kid.json()).id, email: walt.email },
  });
  expect(offered.ok()).toBeTruthy();

  const walts = await browser.newContext();
  try {
    const waltPage = await walts.newPage();
    await signIn(waltPage, { email: walt.email, profile: walt.name });
    await waltPage.goto("/preferences/household");
    const pending = waltPage.getByRole("list", { name: "Pending offers" });
    await expect(pending).toContainText(`${vera.name} offers to share ${quin} with your household`);
    // Until accepted, nothing else of Vera’s household is known here.
    const page = await waltPage.locator(".household").innerText();
    expect(page).not.toContain("Ada");
    await expect(waltPage.getByRole("list", { name: "Adults" })).not.toContainText(vera.name);
    await expect(waltPage.getByRole("list", { name: "Kids" })).not.toContainText(quin);
  } finally {
    await walts.close();
  }
});

test("the owner adds a kid from the Household preferences, sets the kid's PIN and removes the kid", async ({
  page,
  request,
}, info) => {
  await seed(request);
  const name = `Robin ${info.project.name}`;
  await signIn(page);
  await page.getByRole("button", { name: "Ada" }).click();
  await page.getByRole("menuitem", { name: "Preferences" }).click();
  await page.getByRole("link", { name: "Household" }).click();
  await page.getByRole("link", { name: "Add kid" }).click();
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Birthday", { exact: true }).fill("2016-05-01");
  await page.getByRole("button", { name: `Add ${name}` }).click();
  await expect(page.getByRole("heading", { name: "Household" })).toBeVisible();
  const row = page.getByRole("listitem").filter({ hasText: name });
  await expect(row).toContainText(" / ");
  await expect(row).not.toContainText("PIN");

  await row.getByRole("link", { name: "Edit" }).click();
  await expect(page.getByRole("heading", { name: `Edit ${name}` })).toBeVisible();
  await page.getByRole("switch", { name: "Require a PIN" }).check();
  await page.getByLabel("PIN", { exact: true }).fill("2468");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(row).toContainText("PIN");

  await row.getByRole("link", { name: "Edit" }).click();
  await page.getByRole("button", { name: "Remove…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("heading", { name: "Household" })).toBeVisible();
  await expect(row).toHaveCount(0);
});
