import { defineConfig, mergeConfig } from "vitest/config";
import { sourceConditions } from "../../vite.shared.ts";

export default mergeConfig(
  sourceConditions,
  defineConfig({
    test: { name: "web-ui", environment: "jsdom", setupFiles: ["./src/test-setup.ts"] },
  }),
);
