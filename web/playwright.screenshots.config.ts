import { defineConfig } from "@playwright/test";
import { requireEnv, SCALE, VIEWPORT } from "./screenshots/checks";

// The client and admin apps built from this checkout, in Google Chrome, behind their Vite dev
// servers, which proxy /api to the demo server (the client's forwards /admin to the admin's): the
// screenshots show this checkout's apps over the demo's data. E2E_PORT_OFFSET lets parallel
// checkouts run side by side.
const { SCREENSHOTS_SERVER } = requireEnv(["SCREENSHOTS_SERVER"]);
const offset = Number(process.env.E2E_PORT_OFFSET ?? 0);
const WEB = 15174 + offset;
const ADMIN = 15176 + offset;
const env = `RABBIT_EARS_API=${SCREENSHOTS_SERVER} RABBIT_EARS_ADMIN_PORT=${ADMIN}`;

export default defineConfig({
  testDir: "screenshots",
  timeout: 180_000,
  workers: 1,
  globalSetup: "./screenshots/global-setup.ts",
  use: {
    baseURL: `http://localhost:${WEB}`,
    channel: "chrome",
    viewport: VIEWPORT,
    deviceScaleFactor: SCALE,
    launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] },
    trace: "retain-on-failure",
  },
  projects: [
    { name: "web", testMatch: "web.shots.ts" },
    { name: "server", testMatch: "server.shots.ts" },
  ],
  webServer: [
    {
      command: `${env} npm run dev -w @rabbit-ears/admin`,
      url: `http://localhost:${ADMIN}/admin/`,
    },
    {
      command: `${env} npm run dev -w @rabbit-ears/client -- --port ${WEB} --strictPort`,
      url: `http://localhost:${WEB}/`,
    },
  ],
});
