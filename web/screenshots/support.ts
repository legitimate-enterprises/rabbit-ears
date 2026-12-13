import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { API_BASE } from "../src/api/client";
import { pngSize, SCALE, VIEWPORT } from "./checks";

export { requireEnv } from "./checks";

export const api = API_BASE;
const ROOT = resolve(import.meta.dirname, "../../screenshots");

// Text that must never be in a shot: the app's error banners and empty states.
const BROKEN = /Something went wrong|Cannot reach the server|Nothing is playing|Try again/;

/** Writes screenshots/<dir>/<name>.png after checking the page shows no error, and its size. */
export async function shoot(page: Page, dir: string, name: string) {
  await expect(page.locator("body")).not.toContainText(BROKEN);
  await expect(page.locator(".spinner, [aria-busy=true]")).toHaveCount(0);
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

/** Signs a device in through the API, for a second person or a lookup; sign it out after. */
export async function signInApi(request: APIRequestContext, email: string, password: string) {
  const r = await request.post(`${api}/auth/sign-in`, {
    data: { email, password, deviceName: "Screenshots", platform: "web" },
  });
  expect(r.ok(), `sign in as ${email}`).toBeTruthy();
  const body = await r.json();
  return { headers: { Authorization: `Bearer ${body.token}` } as Headers, me: body };
}

export async function signOutApi(request: APIRequestContext, headers: Headers) {
  const r = await request.post(`${api}/auth/sign-out`, { headers });
  expect(r.status(), "sign out").toBe(204);
}
