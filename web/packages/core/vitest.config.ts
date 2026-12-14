import { defineConfig, mergeConfig } from "vitest/config";
import { sourceConditions } from "../../vite.shared.ts";

// Node, not jsdom: core must run where there is no DOM.
export default mergeConfig(
  sourceConditions,
  defineConfig({ test: { name: "core", environment: "node" } }),
);
