import { expect, test, type Page } from "@playwright/test";
import { api, requireEnv, shoot, signOutApi } from "./support";

const env = requireEnv(["SCREENSHOTS_ADMIN_EMAIL", "SCREENSHOTS_ADMIN_PASSWORD"]);
/** The demo's own household; every other one is an app store review account's. */
const HOUSEHOLD = "The Riveras";

type Named = { id: string; name: string; email?: string; householdIds?: string[] };

/**
 * Fails when the shot would show anyone outside The Riveras: another household's name, or
 * another account's name or email, as any text drawn in view, whole. Options of a closed picker
 * are not drawn.
 */
async function onlyRiveras(page: Page, forbidden: string[]) {
  const shown = await page.evaluate(() => {
    const out: string[] = [];
    const inView = (el: Element) => {
      const r = el.getBoundingClientRect();
      return el.checkVisibility() && r.bottom > 0 && r.top < innerHeight;
    };
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const el = n.parentElement;
      if (!el || el.closest("option") || !inView(el)) continue;
      const t = n.textContent?.trim();
      if (t) out.push(t);
    }
    for (const i of document.querySelectorAll("input")) if (i.value && inView(i)) out.push(i.value);
    return out;
  });
  const leaks = shown.filter((t) =>
    forbidden.some((f) => (f.includes("@") ? t.toLowerCase().includes(f) : t === f)),
  );
  expect(leaks, "shows someone outside The Riveras").toEqual([]);
}

/** What a run changed on the demo, put back after it however it ends. */
const undo: (() => Promise<unknown>)[] = [];
test.afterEach(async () => {
  for (const f of undo.reverse()) await f().catch((e) => console.error(e));
  undo.length = 0;
});

test("the admin pages' screenshots", async ({ page, request }) => {
  await page.goto("/#/admin/dashboard");
  await page.getByLabel("Email").fill(env.SCREENSHOTS_ADMIN_EMAIL);
  await page.getByLabel("Password").fill(env.SCREENSHOTS_ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem("rabbit-ears.admin.token") ?? "");
  const headers = { Authorization: `Bearer ${token}` };
  undo.push(() => signOutApi(request, headers));

  const list = async (path: string): Promise<Named[]> => {
    const r = await request.get(`${api}${path}?limit=200`, { headers });
    expect(r.ok(), path).toBeTruthy();
    return (await r.json()).items;
  };
  const households = await list("/households");
  const riveras = households.find((h) => h.name === HOUSEHOLD);
  expect(riveras, `${HOUSEHOLD} on the demo`).toBeTruthy();
  const others = (await list("/accounts")).filter((a) => !a.householdIds?.includes(riveras!.id));
  const forbidden = [
    ...households.filter((h) => h !== riveras).map((h) => h.name),
    ...others.flatMap((a) => [a.name, ...(a.email ? [a.email.toLowerCase()] : [])]),
  ];

  const open = async (slug: string, heading: string) => {
    await page.evaluate((h) => (location.hash = h), `#/admin/${slug}`);
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
  };
  const shot = async (name: string) => {
    // A picked household redraws the page once its answer is in.
    await expect(() => onlyRiveras(page, forbidden)).toPass({ timeout: 10_000 });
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
