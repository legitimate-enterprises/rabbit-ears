import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { API_BASE } from "../packages/core/src/api.ts";
import { pngSize, SCALE, VIEWPORT } from "./checks";

export { requireEnv } from "./checks";

export const api = API_BASE;
const ROOT = resolve(import.meta.dirname, "../../screenshots");

// Text that must never be in a shot: the apps' error banners and empty states.
const BROKEN = /Cannot reach the server|Nothing is playing|Try again/;

/** Opens path in the app already loaded, as a link would, so what plays keeps playing. */
export const go = (page: Page, path: string) =>
  page.evaluate((p) => {
    history.pushState(null, "", p);
    dispatchEvent(new PopStateEvent("popstate"));
  }, path);

/** Writes screenshots/<dir>/<name>.png after checking the page shows no error, and its size. */
export async function shoot(page: Page, dir: string, name: string) {
  await expect(page.locator("body")).not.toContainText(BROKEN);
  // A page's error, or its Loading placeholder while its first data is read.
  await expect(page.locator("[role=alert]").filter({ visible: true })).toHaveCount(0);
  await expect(page.getByText("Loading", { exact: true })).toHaveCount(0);
  // Every image in view loaded, none broken.
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          [...document.images]
            .filter((i) => {
              const r = i.getBoundingClientRect();
              return i.checkVisibility() && r.bottom > 0 && r.top < innerHeight && r.width > 0;
            })
            .filter((i) => !i.complete || !i.naturalWidth)
            .map((i) => i.src),
        ),
      { message: `${name}: images still loading or broken`, timeout: 20_000 },
    )
    .toEqual([]);
  const path = `${ROOT}/${dir}/${name}.png`;
  mkdirSync(dirname(path), { recursive: true });
  await page.screenshot({ path, animations: "disabled", caret: "hide" });
  expect(pngSize(readFileSync(path))).toEqual({
    width: VIEWPORT.width * SCALE,
    height: VIEWPORT.height * SCALE,
  });
}

type Headers = { Authorization: string };

/** Signs a device in through the API. */
export async function signInApi(request: APIRequestContext, email: string, password: string) {
  const r = await request.post(`${api}/auth/sign-in`, {
    data: { email, password, deviceName: "Screenshots", platform: "web" },
  });
  expect(r.ok(), `sign in as ${email}`).toBeTruthy();
  const body = await r.json();
  return {
    headers: { Authorization: `Bearer ${body.token}` } as Headers,
    token: body.token as string,
  };
}

const KEPT = resolve(import.meta.dirname, "../../build/screenshots-tokens.json");

/**
 * The account's device from the last run, signed in again only when the server rejects its token:
 * a client cannot delete its device, so each sign-in would add one to the household for good.
 */
export async function session(request: APIRequestContext, email: string, password: string) {
  const key = `${process.env.SCREENSHOTS_SERVER} ${email}`;
  const kept: Record<string, string> = existsSync(KEPT)
    ? JSON.parse(readFileSync(KEPT, "utf8"))
    : {};
  if (kept[key]) {
    const headers = { Authorization: `Bearer ${kept[key]}` };
    if ((await request.get(`${api}/me`, { headers })).ok()) return { headers, token: kept[key] };
  }
  const fresh = await signInApi(request, email, password);
  kept[key] = fresh.token;
  mkdirSync(dirname(KEPT), { recursive: true });
  writeFileSync(KEPT, JSON.stringify(kept), { mode: 0o600 });
  chmodSync(KEPT, 0o600);
  return fresh;
}
