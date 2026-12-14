// Shared by the client's component tests: the real app and generated client against a mocked
// API, at a path, as a profile. Each test file gets its own copy of this module's state.
import { render } from "@testing-library/react";
import { mockFetch, none, type Handler } from "@rabbit-ears/core/test-support";
import { uid } from "@rabbit-ears/core/uid";
import { newQueryClient, TOKEN_KEY } from "@rabbit-ears/web-ui";
import { App } from "./app";
import { asPageLoad } from "./boot";

export { calls, json, none, until } from "@rabbit-ears/core/test-support";

export const ts = "2026-01-01T00:00:00Z";
export const page = (items: unknown[]) => ({ items });
export const health = { status: "ok", version: "1.0.0", setupRequired: false, serverName: "Den" };

export const acct = (id: number, name: string, kind = "adult", extra = {}) => ({
  id: uid(id),
  kind,
  name,
  isAdmin: false,
  hasPin: false,
  pinLocked: false,
  pending: false,
  filterMode: "ratings",
  createdAt: ts,
  modifiedAt: ts,
  ...extra,
});

/** Helga (1) and her kid Jason (2), acting as active. */
export const me = (active = 1, extra = {}) => ({
  device: { id: uid(1) },
  account: acct(1, "Helga", "adult", { isAdmin: true }),
  activeProfileId: uid(active),
  household: { id: uid(1), name: "Helga", adultId: uid(1), createdAt: ts },
  profiles: [acct(1, "Helga", "adult", { isAdmin: true }), acct(2, "Jason", "kid")],
  locked: false,
  ...extra,
});

export const item = (id: number, kind: string, extra = {}) => ({
  id: uid(id),
  libraryId: uid(1),
  kind,
  parsedTitle: `T${id}`,
  addedAt: ts,
  modifiedAt: ts,
  ...extra,
});

/** What every signed-in page reads first. */
export const shell = (extra: Record<string, Handler | unknown> = {}) => ({
  "GET /health": health,
  "GET /me": me(),
  "GET /libraries": page([{ id: uid(1), name: "Movies", kind: "movies" }]),
  "POST /me/lock": {},
  "POST /auth/media-cookie": none,
  ...extra,
});

/**
 * Renders the app at path, signed in when a token is given, answering from routes. Remember
 * profile is on by default, so a page load stays where it is.
 */
export function renderApp(
  path: string,
  routes: Record<string, Handler | unknown>,
  { token = "tok" as string | null } = {},
) {
  history.replaceState(null, "", path);
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
  asPageLoad();
  const client = newQueryClient();
  return { client, ...render(<App client={client} fetch={mockFetch(routes)} />) };
}
