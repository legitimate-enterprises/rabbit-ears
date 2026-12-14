import react from "@vitejs/plugin-react";
import { defineConfig, mergeConfig } from "vitest/config";
import { apiProxy, sourceConditions } from "../../vite.shared.ts";

/** The admin app's dev server, which this one forwards /admin/ to, as the Go server serves both. */
const admin = `http://localhost:${process.env.RABBIT_EARS_ADMIN_PORT ?? 5174}`;

export default mergeConfig(
  sourceConditions,
  defineConfig({
    plugins: [react()],
    server: {
      port: 5173,
      proxy: { ...apiProxy, "/admin": { target: admin, ws: true } },
    },
    build: {
      outDir: "../../dist",
      emptyOutDir: true,
      // Raised for hls.js, which loads on demand.
      chunkSizeWarningLimit: 600,
    },
    test: {
      name: "client",
      environment: "jsdom",
      setupFiles: ["../../packages/web-ui/src/test-setup.ts"],
    },
  }),
);
