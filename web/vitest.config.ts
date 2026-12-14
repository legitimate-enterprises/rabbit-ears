import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      "packages/*",
      "apps/*",
      // The screenshot tooling's own checks.
      { test: { name: "screenshots", include: ["screenshots/*.test.ts"], environment: "node" } },
    ],
  },
});
