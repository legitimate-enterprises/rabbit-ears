// What every Vite and Vitest config here shares: workspace packages resolve to their TypeScript
// sources through the "source" export condition, so nothing needs building first.
import { defaultClientConditions, defaultServerConditions, type UserConfig } from "vite";

export const sourceConditions: UserConfig = {
  resolve: { conditions: ["source", ...defaultClientConditions] },
  ssr: { resolve: { conditions: ["source", ...defaultServerConditions] } },
};

/** The Go server the dev servers proxy /api to. */
export const apiTarget = process.env.RABBIT_EARS_API ?? "http://localhost:8477";

// The proxy keeps the Host header, so URLs the server builds from it, such as the single
// sign-on callback, point back at the dev server. A server over HTTPS, such as the demo, sits
// behind a proxy of its own that routes by Host, so it is sent its own.
export const apiProxy = {
  "/api": { target: apiTarget, changeOrigin: apiTarget.startsWith("https:") },
};
