import { defineConfig } from "vitest/config";

// The proxy keeps the Host header, so URLs the server builds from it, such as
// the single sign-on callback, point back at this dev server.
const api = process.env.RABBIT_EARS_API ?? "http://localhost:8477";
export default defineConfig({
  server: { port: 5173, proxy: { "/api": { target: api, changeOrigin: false } } },
  // Raised for hls.js, which loads on demand.
  build: { chunkSizeWarningLimit: 600 },
  test: { environment: "jsdom" },
});
