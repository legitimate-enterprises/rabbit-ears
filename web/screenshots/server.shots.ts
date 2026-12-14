import { expect, test } from "@playwright/test";
import { api, requireEnv, session, shoot } from "./support";

const env = requireEnv(["SCREENSHOTS_ADMIN_EMAIL", "SCREENSHOTS_ADMIN_PASSWORD"]);
const HOUSEHOLD = "The Riveras";

type Named = { id: string; name: string };

/** What a run changed on the demo, put back after it however it ends. */
const undo: (() => Promise<unknown>)[] = [];
test.afterEach(async () => {
  for (const f of undo.reverse()) await f().catch((e) => console.error(e));
  undo.length = 0;
});

test("the admin pages' screenshots", async ({ page, request }) => {
  const { headers, token } = await session(
    request,
    env.SCREENSHOTS_ADMIN_EMAIL,
    env.SCREENSHOTS_ADMIN_PASSWORD,
  );
  await page.addInitScript((t) => localStorage.setItem("rabbit-ears.admin.token", t), token);
  await page.goto("/#/admin/dashboard");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();

  const list = async (path: string): Promise<Named[]> => {
    const r = await request.get(`${api}${path}?limit=200`, { headers });
    expect(r.ok(), path).toBeTruthy();
    return (await r.json()).items;
  };
  const households = await list("/households");
  const riveras = households.find((h) => h.name === HOUSEHOLD);
  expect(riveras, `${HOUSEHOLD} on the demo`).toBeTruthy();

  const open = async (slug: string, heading: string) => {
    await page.evaluate((h) => (location.hash = h), `#/admin/${slug}`);
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
  };
  const shot = async (name: string) => {
    // A picked household redraws the page once its answer is in.
    await page.waitForLoadState("networkidle");
    await shoot(page, "server", name);
  };
  const onlyHousehold = async () => {
    const picker = page.getByRole("combobox", { name: "Household" });
    await picker.selectOption({ label: HOUSEHOLD });
    await expect(picker).toHaveValue(riveras!.id);
  };

  await open("dashboard", "Dashboard");
  await expect(page.getByRole("heading", { name: /Libraries/ })).toBeVisible();
  // A session's Stop is an icon alone.
  for (const b of await page.getByRole("button", { name: /^Stop/ }).all())
    await expect(b).toHaveText("");
  await shot("01-dashboard");

  await open("libraries", "Libraries");
  await expect(page.getByRole("button", { name: "Scan now" }).first()).toBeVisible();
  await shot("02-libraries");

  await open("stations", "Stations");
  await onlyHousehold();
  await expect(page.getByText("Blender Cinema")).toBeVisible();
  await shot("03-stations");

  await open("occasions", "Occasions");
  await expect(page.getByText("In season", { exact: true })).toBeVisible();
  await shot("04-occasions");

  await open("households", "Households");
  await onlyHousehold();
  await expect(page.getByText("Theo").first()).toBeVisible();
  await shot("05-households");

  await open("tasks", "Tasks");
  await expect(page.getByRole("button", { name: "Run now" }).first()).toBeVisible();
  await shot("06-tasks");

  await open("settings", "Settings");
  await expect(page.getByRole("textbox").first()).toHaveValue(/\S/);
  await shot("07-settings");
});
