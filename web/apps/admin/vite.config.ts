import react from "@vitejs/plugin-react";
import { defineConfig, mergeConfig } from "vitest/config";
import { apiProxy, sourceConditions } from "../../vite.shared.ts";

// Served under /admin/, beside the client: the client's dev server forwards /admin to this one,
// and the build lands in the client's dist/admin/, which the Go server embeds.
export default mergeConfig(
  sourceConditions,
  defineConfig({
    base: "/admin/",
    plugins: [react()],
    // The icons are the client's, at the site root.
    publicDir: false,
    server: {
      port: Number(process.env.RABBIT_EARS_ADMIN_PORT ?? 5174),
      strictPort: true,
      proxy: apiProxy,
    },
    build: { outDir: "../../dist/admin", emptyOutDir: true },
    test: {
      name: "admin",
      environment: "jsdom",
      setupFiles: ["../../packages/web-ui/src/test-setup.ts"],
    },
  }),
);
