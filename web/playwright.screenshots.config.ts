import { defineConfig } from "@playwright/test";
import { requireEnv, SCALE, VIEWPORT } from "./screenshots/checks";

// The web client built from this checkout, in Google Chrome, behind the Vite dev
// server, which proxies /api to the demo server: the screenshots show this
// checkout's client over the demo's data.
const { SCREENSHOTS_SERVER } = requireEnv(["SCREENSHOTS_SERVER"]);
const WEB = 15174;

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
  webServer: {
    command: `RABBIT_EARS_API=${SCREENSHOTS_SERVER} npx vite --config legacy.vite.config.ts --port ${WEB} --strictPort`,
    url: `http://localhost:${WEB}/`,
  },
});
