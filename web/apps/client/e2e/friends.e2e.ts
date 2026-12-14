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
  const code = await (
    await request.post(`${api}/join-codes`, {
      headers,
      data: { accountId: (await made.json()).id, expiresInDays: 7 },
    })
  ).json();
  const join = await request.post(`${api}/join/${code.code}`, {
    data: { name, password, deviceName: "e2e", platform: "web" },
  });
  expect(join.ok()).toBeTruthy();
  return { name, email, headers: { Authorization: `Bearer ${(await join.json()).token}` } };
}

test("an adult asks two emails alike, is accepted by one, and removes them", async ({
  page,
  request,
}, info) => {
  const headers = await seed(request);
  const wren = await joined(request, headers, "Wren", info.project.name);
  await signIn(page);
  await page.getByRole("button", { name: "Ada" }).click();
  await page.getByRole("menuitem", { name: "Preferences" }).click();
  await page
    .getByRole("navigation", { name: "Preferences sections" })
    .getByRole("link", { name: "Friends" })
    .click();
  await expect(page.getByRole("heading", { name: "Friends", level: 2 })).toBeVisible();

  for (const email of [wren.email, "nobody@example.com"]) {
    await page.getByRole("button", { name: "Add Friend" }).click();
    const sheet = page.getByRole("dialog", { name: "Add Friend" });
    await sheet.getByLabel("Email").fill(email);
    await sheet.getByRole("button", { name: "Send Request" }).click();
    await expect(sheet).toBeHidden();
    await expect(
      page.getByRole("status").filter({
        hasText: "If they’re on this server, they’ll get your friend request.",
      }),
    ).not.toHaveCount(0);
  }
  await page.getByText("Sent (2)").click();
  const rows = page.locator("details li");
  await expect(rows).toHaveCount(2);
  const html = await rows.evaluateAll(
    (lis, email) =>
      lis.map((li) => li.innerHTML.replace(email, "x").replace("nobody@example.com", "x")),
    wren.email,
  );
  expect(html[0]).toBe(html[1]);

  const { incoming } = await (
    await request.get(`${api}/friend-requests`, { headers: wren.headers })
  ).json();
  expect(incoming).toHaveLength(1);
  expect(
    (
      await request.post(`${api}/friend-requests/${incoming[0].id}/accept`, {
        headers: wren.headers,
      })
    ).status(),
  ).toBe(204);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const friends = page.getByRole("region", { name: "Friends" });
  await expect(friends.getByText(wren.name, { exact: true })).toBeVisible();
  await expect(page.getByText("Sent (1)")).toBeVisible();

  await friends.getByRole("button", { name: `More for ${wren.name}` }).click();
  await page.getByRole("menuitem", { name: "Remove Friend" }).click();
  const confirm = page.getByRole("dialog", { name: `Remove ${wren.name}?` });
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(confirm).toBeHidden();
  await expect(friends.getByText(wren.name, { exact: true })).toBeHidden();

  // Sent stays open across the redraws since it was opened.
  await page.getByRole("button", { name: "Withdraw" }).click();
  await expect(page.locator("details")).toHaveCount(0);
});

test("an adult sees only the name a request carries, and a friend only once accepted", async ({
  page,
  request,
}, info) => {
  const headers = await seed(request);
  const sage = await joined(request, headers, "Sage", info.project.name);
  await joined(request, headers, "Rory", info.project.name);
  // Rory is another household's adult the owner never befriends: nothing of Rory is shown.
  const asked = await request.post(`${api}/friend-requests`, {
    headers: sage.headers,
    data: { email: "ada@example.com" },
  });
  expect(asked.ok()).toBeTruthy();
  await signIn(page);
  await page.goto("/preferences/friends");
  await expect(page.getByRole("region", { name: "Requests" })).toContainText(sage.name);
  await expect(page.getByRole("link", { name: /Friends, 1 request/ })).toBeVisible();
  await expect(page.locator(".pane")).not.toContainText("Rory");
  await page.getByRole("button", { name: "Accept" }).click();
  await expect(
    page.getByRole("region", { name: "Friends" }).getByText(sage.name, { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Requests" })).toHaveCount(0);
  await expect(page.locator(".pane")).not.toContainText("Rory");
});
