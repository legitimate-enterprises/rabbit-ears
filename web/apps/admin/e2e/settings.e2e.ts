import { expect, test, type Page } from "@playwright/test";
import { api, email, fromElsewhere, password } from "../../../playwright/support";
import { admin, open, unique } from "./profiles-support";

const card = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

test("an admin renames the server and the sidebar and sign-in follow", async ({
  page,
  request,
}) => {
  const headers = await admin(request);
  const name = unique("Den");
  await open(page, "settings", "Settings");
  const field = card(page, "Server").getByRole("textbox", { name: "Server name" });
  await field.fill(name);
  await field.press("Enter");
  await expect(card(page, "Server").getByText("Saved")).toBeVisible();
  await expect(page.locator("aside .brand")).toContainText(name);
  await expect(page).toHaveTitle(`Settings - ${name} Admin`);
  await page.reload();
  await expect(field).toHaveValue(name);
  // Put it back for the specs that follow.
  await field.fill("Den");
  await field.press("Enter");
  await expect(card(page, "Server").getByText("Saved")).toBeVisible();
  expect((await (await request.get(`${api}/health`, { headers })).json()).serverName).toBe("Den");
});

test("an admin's settings save as they change and are there after a reload", async ({
  page,
  request,
}) => {
  const headers = await admin(request);
  const was = await (await request.get(`${api}/settings`, { headers })).json();
  await open(page, "settings", "Settings");
  const gravatar = card(page, "Profiles").getByRole("switch", { name: "Gravatar" });
  const transcodes = card(page, "Transcoding").getByRole("combobox", {
    name: "Simultaneous transcodes",
  });
  const readAhead = card(page, "Transcoding").getByRole("combobox", { name: "Read-ahead" });
  const source = card(page, "Metadata sources").getByRole("combobox", { name: "Metadata source" });
  try {
    await gravatar.click();
    await expect(card(page, "Profiles").getByText("Saved")).toBeVisible();
    await transcodes.selectOption("5");
    await readAhead.selectOption({ label: "10 minutes" });
    await source.selectOption("remote");
    await expect(card(page, "Metadata sources").getByText("Saved")).toBeVisible();
    // A remote source without a TMDB key says movies and TV stay local.
    await expect(card(page, "Metadata sources")).toContainText("No TMDB key is set");
    await expect(card(page, "Metadata sources").getByText("Not configured")).toBeVisible();

    await page.reload();
    await expect(gravatar).toBeChecked();
    await expect(transcodes).toHaveValue("5");
    await expect(readAhead).toHaveValue("600");
    await expect(source).toHaveValue("remote");
    const now = await (await request.get(`${api}/settings`, { headers })).json();
    expect(now).toMatchObject({
      gravatar: true,
      maxTranscodes: 5,
      readAheadSeconds: 600,
      metadata: { source: "remote" },
    });
  } finally {
    await request.put(`${api}/settings`, {
      headers,
      data: {
        serverName: was.serverName,
        gravatar: !!was.gravatar,
        maxTranscodes: was.maxTranscodes,
        readAheadSeconds: was.readAheadSeconds,
        metadataSource: was.metadata.source ?? "local",
        metadataMode: was.metadata.mode ?? "only",
      },
    });
  }
});

test("an admin sets up email, which stays off until a host and From are saved", async ({
  page,
  request,
}) => {
  const headers = await admin(request);
  await open(page, "settings", "Settings");
  const mail = card(page, "Email");
  const send = mail.getByRole("switch", { name: "Send email" });
  await expect(send).not.toBeChecked();
  await expect(mail.getByLabel("Mail server host")).toHaveCount(0);
  await send.click();
  await expect(mail.getByText("Fill in the mail server and From to start sending.")).toBeVisible();
  await expect(mail.getByRole("button", { name: "Send Test Email" })).toBeVisible();

  await mail.getByLabel("Mail server host").fill("smtp.example.com");
  await mail.getByLabel("Port").fill("587");
  await mail.getByLabel("Port").press("Enter");
  await expect(mail.getByText("Saved").first()).toBeVisible();
  await mail.getByRole("combobox", { name: "Encryption" }).selectOption("starttls");
  await mail.getByLabel("Username").fill("ada");
  await mail.getByLabel("Username").press("Enter");
  await mail.getByLabel("Password").fill("an app password");
  await mail.getByLabel("Password").press("Enter");
  await expect(mail.getByLabel("Password")).toHaveAttribute(
    "placeholder",
    "Saved. Type to replace.",
  );
  await expect(mail.getByLabel("Password")).toHaveValue("");
  const from = mail.getByLabel("From");
  await from.fill("tv@example.com");
  await from.press("Enter");
  await expect(mail.getByText("Fill in the mail server and From to start sending.")).toBeHidden();

  await page.reload();
  await expect(send).toBeChecked();
  await expect(mail.getByLabel("Mail server host")).toHaveValue("smtp.example.com");
  await expect(mail.getByLabel("Port")).toHaveValue("587");
  await expect(mail.getByLabel("From")).toHaveValue("tv@example.com");
  expect((await (await request.get(`${api}/settings`, { headers })).json()).email).toMatchObject({
    enabled: true,
    host: "smtp.example.com",
    encryption: "starttls",
    hasPassword: true,
  });
  // Without a public address the links in email would be dead.
  await expect(mail.getByText(/Links in email need a public address/)).toBeVisible();

  await send.click();
  await expect(mail.getByLabel("Mail server host")).toHaveCount(0);
  await page.reload();
  await expect(send).not.toBeChecked();
});

test("an admin changes their password, then changes it back", async ({ page, request }) => {
  await admin(request);
  await open(page, "settings", "Settings");
  const account = card(page, "Admin account");
  const change = async (from: string, to: string, confirm = to) => {
    await account.getByRole("button", { name: "Change password" }).click();
    await account.getByLabel("Current password").fill(from);
    await account.getByLabel("New password", { exact: true }).fill(to);
    await account.getByLabel("Confirm new password").fill(confirm);
    await account.getByRole("button", { name: "Change password" }).click();
  };
  await expect(account.getByText(`Signed in as ${email}`)).toBeVisible();
  await change(password, "short");
  await expect(account.getByRole("alert")).toHaveText("Use at least 12 characters.");
  await account.getByLabel("New password", { exact: true }).fill("a longer password");
  await account.getByLabel("Confirm new password").fill("another longer one");
  await account.getByRole("button", { name: "Change password" }).click();
  await expect(account.getByRole("alert")).toHaveText("The passwords do not match.");
  await account.getByRole("button", { name: "Cancel" }).click();

  const next = "a different password entirely";
  await change(password, next);
  await expect(
    account.getByText("Password changed. Your other devices are signed out."),
  ).toBeVisible();
  const old = await request.post(`${api}/auth/sign-in`, {
    headers: fromElsewhere(),
    data: { email, password, deviceName: "old", platform: "web" },
  });
  expect(old.ok()).toBeFalsy();
  await change(next, password);
  await expect(
    account.getByText("Password changed. Your other devices are signed out."),
  ).toBeVisible();
  const again = await request.post(`${api}/auth/sign-in`, {
    data: { email, password, deviceName: "restored", platform: "web" },
  });
  expect(again.ok()).toBeTruthy();
});

test("an admin makes, rotates and revokes an API key", async ({ page, request }) => {
  await admin(request);
  const name = unique("Home Assistant");
  await open(page, "settings", "Settings");
  const keys = card(page, "API keys");
  await keys.getByRole("button", { name: "New API Key" }).click();
  const make = page.getByRole("dialog", { name: "New API Key" });
  await make.getByLabel("Name").fill(name);
  await make.getByRole("radio", { name: /Read and write/ }).check();
  await make.getByLabel("Expires").selectOption({ label: "In 30 days" });
  await make.getByRole("button", { name: "Create Key" }).click();
  const secret = page.getByRole("dialog", { name: "Copy your key now" });
  const first = (await secret.locator(".secret").textContent())!;
  expect(first.length).toBeGreaterThan(20);
  await secret.getByRole("button", { name: "Done" }).click();
  const row = keys.getByRole("row", { name: new RegExp(name) });
  await expect(row).toContainText("Read and write");
  await expect(row).toContainText(/[A-Z][a-z]{2} \d{1,2}, \d{4}/);
  // The key acts as the admin who made it.
  expect(
    (await request.get(`${api}/libraries`, { headers: { Authorization: `Bearer ${first}` } })).ok(),
  ).toBeTruthy();

  await row.getByRole("button", { name: "Edit" }).click();
  const sheet = page.getByRole("dialog", { name: `Edit ${name}` });
  await sheet.getByRole("button", { name: "Rotate" }).click();
  await page
    .getByRole("dialog", { name: "Are you sure?" })
    .getByRole("button", { name: "Yes" })
    .click();
  const rotated = page.getByRole("dialog", { name: "Copy your key now" });
  const second = (await rotated.locator(".secret").textContent())!;
  expect(second).not.toBe(first);
  await rotated.getByRole("button", { name: "Done" }).click();
  expect(
    (
      await request.get(`${api}/libraries`, { headers: { Authorization: `Bearer ${first}` } })
    ).status(),
  ).toBe(401);
  expect(
    (
      await request.get(`${api}/libraries`, { headers: { Authorization: `Bearer ${second}` } })
    ).ok(),
  ).toBeTruthy();

  await row.getByRole("button", { name: "Edit" }).click();
  await sheet.getByRole("button", { name: "Revoke" }).click();
  await page
    .getByRole("dialog", { name: "Are you sure?" })
    .getByRole("button", { name: "Yes" })
    .click();
  await expect(row).toHaveCount(0);
  expect(
    (
      await request.get(`${api}/libraries`, { headers: { Authorization: `Bearer ${second}` } })
    ).status(),
  ).toBe(401);
});

test("an admin clears the transcode cache, queues a metadata refresh and reads the server's facts", async ({
  page,
  request,
}) => {
  await admin(request);
  await open(page, "settings", "Settings");
  const zone = card(page, "Danger zone");
  await zone.getByRole("button", { name: "Clear cache" }).click();
  await page
    .getByRole("dialog", { name: "Are you sure?" })
    .getByRole("button", { name: "No" })
    .click();
  await expect(zone.getByText("Cleared")).toBeHidden();
  await zone.getByRole("button", { name: "Clear cache" }).click();
  await page
    .getByRole("dialog", { name: "Are you sure?" })
    .getByRole("button", { name: "Yes" })
    .click();
  await expect(zone.getByText("Cleared")).toBeVisible();
  await zone.getByRole("button", { name: "Refresh all" }).click();
  await page
    .getByRole("dialog", { name: "Are you sure?" })
    .getByRole("button", { name: "Yes" })
    .click();
  await expect(zone.getByText("Queued")).toBeVisible();

  const about = card(page, "About this server");
  await expect(about.getByText(/^Rabbit Ears \d/)).toBeVisible();
  await expect(about.getByText("RABBIT_EARS_PORT")).toBeVisible();
  await expect(about.locator("input, select, button")).toHaveCount(0);
});
