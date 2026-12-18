// Shared by the admin's component tests: the real app and generated client against a mocked
// API, at a path under /admin. Each test file gets its own copy of this module's state.
import { render } from "@testing-library/react";
import { mockFetch, none, type Handler } from "@rabbit-ears/core/test-support";
import { uid } from "@rabbit-ears/core/uid";
import { newQueryClient, TOKEN_KEY } from "@rabbit-ears/web-ui";
import { App } from "./app";

export { calls, json, none, until } from "@rabbit-ears/core/test-support";

export const ts = "2026-01-01T00:00:00Z";
export const page = (items: unknown[]) => ({ items });
export const health = { status: "ok", version: "1.2.3", setupRequired: false, serverName: "Den" };

const ada = {
  id: uid(1),
  kind: "adult",
  name: "Ada",
  email: "ada@example.com",
  isAdmin: true,
  hasPin: false,
  pinLocked: false,
  pending: false,
  filterMode: "ratings",
  createdAt: ts,
  modifiedAt: ts,
};

/** Ada, the admin, acting as active. */
export const me = (active = 1, extra = {}) => ({
  device: { id: uid(9) },
  account: ada,
  activeProfileId: uid(active),
  household: { id: uid(1), name: "Ada", adultId: uid(1), createdAt: ts },
  profiles: [ada],
  locked: false,
  ...extra,
});

export const serverSettings = {
  serverName: "Den",
  tasksPaused: false,
  dataDir: "/Volumes/Media/.rabbit-ears",
  port: 8477,
  databasePath: "/Volumes/Media/.rabbit-ears/rabbit-ears.db",
  storage: {
    transcodeCacheBytes: 1_200_000_000,
    transcodeCacheCapBytes: 20_000_000_000,
    diskFreeBytes: 5_800_000_000_000,
    diskTotalBytes: 20_000_000_000_000,
  },
  hardware: {
    cpuModel: "Apple M2 Max",
    cores: 12,
    memoryBytes: 32_000_000_000,
    videoToolbox: true,
  },
  metadata: { hasTmdbKey: true, ownTmdbKey: true },
  requestsEnabled: false,
  requestsAutoApprove: false,
  email: { enabled: false, port: 465, encryption: "tls", hasPassword: false },
  maxTranscodes: 3,
  transcodeCacheCapBytes: 20_000_000_000,
  readAheadSeconds: 300,
};
export const attribution = {
  provider: "TMDB",
  text: "This product uses the TMDB API but is not endorsed or certified by TMDB.",
  url: "https://www.themoviedb.org",
};

/** What every admin page reads first. */
export const shell = (extra: Record<string, Handler | unknown> = {}) => ({
  "GET /health": health,
  "GET /me": me(),
  "GET /attention": { identity: 0, unstreamable: 0, missing: 0, failed: 0 },
  "GET /extensions": page([]),
  "POST /auth/media-cookie": none,
  ...extra,
});

/** Renders the admin app at path, under /admin, signed in unless token is null. */
export function renderAdmin(
  path: string,
  routes: Record<string, Handler | unknown>,
  { token = "tok" as string | null } = {},
) {
  history.replaceState(null, "", `/admin${path}`);
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
  const client = newQueryClient();
  return { client, ...render(<App client={client} fetch={mockFetch(routes)} />) };
}
