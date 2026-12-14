import { defineConfig } from "vitest/config";

// The proxy keeps the Host header, so URLs the server builds from it, such as
// the single sign-on callback, point back at this dev server. A server over
// HTTPS, such as the demo `make screenshots` uses, sits behind a proxy of its
// own that routes by Host, so it is sent its own.
const api = process.env.RABBIT_EARS_API ?? "http://localhost:8477";
export default defineConfig({
  // The icons moved with the client app.
  publicDir: "apps/client/public",
  server: {
    port: 5173,
    proxy: { "/api": { target: api, changeOrigin: api.startsWith("https:") } },
  },
  // Raised for hls.js, which loads on demand.
  build: { chunkSizeWarningLimit: 600 },
  test: { environment: "jsdom" },
});
