import { defineConfig } from "@playwright/test";
import { API_BASE } from "./packages/core/src/api.ts";
import { tmdbStubPort } from "./playwright/tmdb-stub.ts";

// Real server (built from ../server, fresh database, the fixtures as media) behind the client's
// Vite dev server, which proxies /api to it and /admin to the admin app's dev server.
// E2E_PORT_OFFSET lets parallel checkouts run their suites side by side.
const offset = Number(process.env.E2E_PORT_OFFSET ?? 0);
const API = 18477 + offset;
const WEB = 15173 + offset;
const ADMIN = 15175 + offset;
const data = `${process.env.TMPDIR ?? "/tmp"}/rabbit-ears-e2e${offset ? `-${offset}` : ""}`;

export default defineConfig({
  testDir: "apps",
  testMatch: /\/e2e\/[^/]+\.e2e\.ts$/,
  timeout: 90_000,
  workers: 1,
  use: { baseURL: `http://localhost:${WEB}`, trace: "retain-on-failure" },
  // Google Chrome, not the bundled Chromium, which has no H.264 or HLS. The client's specs run
  // in Firefox and WebKit too, after Chrome's.
  projects: [
    {
      name: "chrome",
      use: {
        channel: "chrome",
        launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] },
      },
    },
    {
      name: "firefox",
      testMatch: /\/client\/e2e\/[^/]+\.e2e\.ts$/,
      dependencies: ["chrome"],
      use: {
        browserName: "firefox",
        launchOptions: { firefoxUserPrefs: { "media.autoplay.default": 0 } },
      },
    },
    {
      name: "webkit",
      testMatch: /\/client\/e2e\/[^/]+\.e2e\.ts$/,
      dependencies: ["chrome"],
      use: { browserName: "webkit" },
    },
  ],
  webServer: [
    {
      command: `rm -rf ${data} && mkdir -p ${data} && (cd ../server && go build -o ${data}/rabbit-ears ./cmd/rabbit-ears) && RABBIT_EARS_PORT=${API} RABBIT_EARS_DB=${data}/re.db RABBIT_EARS_DATA=${data} RABBIT_EARS_TMDB_URL=http://127.0.0.1:${tmdbStubPort} ${data}/rabbit-ears`,
      url: `http://localhost:${API}${API_BASE}/health`,
      timeout: 180_000,
    },
    {
      command: `RABBIT_EARS_API=http://localhost:${API} RABBIT_EARS_ADMIN_PORT=${ADMIN} npm run dev -w @rabbit-ears/admin`,
      url: `http://localhost:${ADMIN}/admin/`,
    },
    {
      command: `RABBIT_EARS_API=http://localhost:${API} RABBIT_EARS_ADMIN_PORT=${ADMIN} npm run dev -w @rabbit-ears/client -- --port ${WEB} --strictPort`,
      url: `http://localhost:${WEB}/`,
    },
  ],
});
