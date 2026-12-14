import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

// Core runs where there is no DOM and no Node, as React Native: whatever a platform provides
// is injected by the app that uses it.
const platformGlobals = [
  "document",
  "window",
  "localStorage",
  "sessionStorage",
  "navigator",
  "location",
  "history",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "CustomEvent",
  "BroadcastChannel",
  "matchMedia",
  "requestAnimationFrame",
  "process",
  "Buffer",
].map((name) => ({ name, message: "Core is platform-free: take it as an injected dependency." }));

export default tseslint.config(
  {
    ignores: [
      "**/dist",
      "build",
      "node_modules",
      "test-results",
      "playwright-report",
      "packages/core/src/schema.gen.ts",
      // The legacy app, which the store screenshots still serve until they move to the apps.
      "src",
      "screenshots",
      "index.html",
      "legacy.*.ts",
      "playwright.screenshots.config.ts",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["packages/web-ui/**/*.{ts,tsx}", "apps/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    files: ["packages/core/src/**/*.ts"],
    ignores: ["packages/core/src/**/*.test.ts", "packages/core/src/test-support.ts"],
    rules: {
      "no-restricted-globals": ["error", ...platformGlobals],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["react", "react-*", "react/*"], message: "Core is React-free." },
            { group: ["node:*"], message: "Core is platform-free." },
          ],
        },
      ],
    },
  },
);
