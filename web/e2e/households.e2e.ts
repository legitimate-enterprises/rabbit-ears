import { expect, test, type APIRequestContext } from "@playwright/test";
import { api, password, seed, signIn } from "./support";

type Headers = { Authorization: string };

/** An adult the admin adds, who joins with their code into a household of their own. */
async function joined(request: APIRequestContext, headers: Headers, name: string) {
  const made = await request.post(`${api}/accounts`, {
    headers,
    data: { kind: "adult", name, email: `${name.toLowerCase()}@example.com`, isAdmin: false },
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
  return { Authorization: `Bearer ${(await join.json()).token}` };
}

test("an adult shares a kid by email and the other adult accepts it", async ({
  browser,
  request,
}) => {
  const headers = await seed(request);
  const nora = await joined(request, headers, "Nora");
  await joined(request, headers, "Marcus");
  const kid = await request.post(`${api}/profiles`, {
    headers: nora,
    data: { name: "Pip", birthday: "2018-04-02", filterMode: "ratings" },
  });
  expect(kid.ok()).toBeTruthy();

  const offering = await (await browser.newContext()).newPage();
  await signIn(offering, { email: "nora@example.com", profile: "Nora" });
  await offering.getByRole("button", { name: "Nora" }).click();
  await offering.getByRole("menuitem", { name: "Preferences" }).click();
  await offering.getByRole("link", { name: "Household" }).click();
  const pip = offering.getByRole("listitem").filter({ hasText: "Pip" });
  await pip.getByRole("link", { name: "Edit" }).click();
  await offering.getByRole("button", { name: "Share…" }).click();
  const sheet = offering.getByRole("dialog", { name: "Share Pip" });
  await expect(sheet.getByRole("button", { name: "Send Offer" })).toBeDisabled();
  await sheet.getByLabel("Email").fill("marcus@example.com");
  await sheet.getByRole("button", { name: "Send Offer" }).click();
  await offering.getByRole("link", { name: "Cancel" }).click();
  const sent = offering
    .getByRole("list", { name: "Pending offers" })
    .getByRole("listitem")
    .filter({ hasText: "marcus@example.com" });
  await expect(sent).toBeVisible();

  const accepting = await (await browser.newContext()).newPage();
  await signIn(accepting, { email: "marcus@example.com", profile: "Marcus" });
  await accepting.getByRole("button", { name: "Marcus" }).click();
  await accepting.getByRole("menuitem", { name: "Preferences" }).click();
  await accepting.getByRole("link", { name: "Household" }).click();
  await expect(accepting.getByText("Nora offers to share Pip with your household")).toBeVisible();
  await accepting.getByRole("button", { name: "Accept" }).click();
  await expect(accepting.getByText("In 2 households")).toBeVisible();
  await accepting.evaluate(() => (location.hash = "#/who"));
  await expect(accepting.getByRole("link", { name: "Pip" })).toBeVisible();
  // The offering household hears the offer go, with no reload.
  await expect(sent).toBeHidden({ timeout: 20_000 });
});
