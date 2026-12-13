import { expect, request as playwright } from "@playwright/test";
import { grownDevices, requireEnv } from "./checks";
import { api, session } from "./support";

const env = requireEnv([
  "SCREENSHOTS_SERVER",
  "SCREENSHOTS_EMAIL",
  "SCREENSHOTS_PASSWORD",
  "SCREENSHOTS_GUEST_EMAIL",
  "SCREENSHOTS_GUEST_PASSWORD",
  "SCREENSHOTS_ADMIN_EMAIL",
  "SCREENSHOTS_ADMIN_PASSWORD",
]);

/** The devices, revoked ones too, of each account a run signs in as, counted by the admin. */
async function count() {
  const request = await playwright.newContext({ baseURL: env.SCREENSHOTS_SERVER });
  const admin = await session(request, env.SCREENSHOTS_ADMIN_EMAIL, env.SCREENSHOTS_ADMIN_PASSWORD);
  const counts: Record<string, number> = {};
  for (const [name, email, password] of [
    ["maya", env.SCREENSHOTS_EMAIL, env.SCREENSHOTS_PASSWORD],
    ["theo", env.SCREENSHOTS_GUEST_EMAIL, env.SCREENSHOTS_GUEST_PASSWORD],
    ["admin", env.SCREENSHOTS_ADMIN_EMAIL, env.SCREENSHOTS_ADMIN_PASSWORD],
  ]) {
    const who = await session(request, email, password);
    const me = await (await request.get(`${api}/me`, { headers: who.headers })).json();
    const r = await request.get(`${api}/devices?accountId=${me.account.id}&limit=200`, {
      headers: admin.headers,
    });
    expect(r.ok(), `list ${name}'s devices`).toBeTruthy();
    counts[name] = (await r.json()).items.length;
  }
  await request.dispose();
  return counts;
}

// The accounts are signed in before the first count, so a first run's own devices are not leaks.
export default async function setup() {
  const before = await count();
  return async () => {
    const grown = grownDevices(before, await count());
    if (grown.length) throw new Error(`the run left devices on the demo: ${grown.join("; ")}`);
  };
}
