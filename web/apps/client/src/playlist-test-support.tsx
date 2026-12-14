// Mounts one component under a signed-in session, a router and a query cache, against a mocked
// API: for the pieces a page is built of, which no route mounts alone.
import { Suspense, type ReactNode } from "react";
import { render } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router";
import { API_BASE, createApi } from "@rabbit-ears/core";
import { mockFetch, type Handler } from "@rabbit-ears/core/test-support";
import { newQueryClient } from "@rabbit-ears/web-ui";
import { SessionContext, type Session } from "./session";
import { acct, health, me } from "./test-support";

/** Shows where the router is, for tests that follow a navigation. */
export function Here() {
  const l = useLocation();
  return <output data-testid="here">{l.pathname + l.search}</output>;
}

export function renderWithSession(
  ui: ReactNode,
  routes: Record<string, Handler | unknown>,
  { kid = false }: { kid?: boolean } = {},
) {
  const m = me(kid ? 2 : 1);
  const session: Session = {
    api: createApi({ baseUrl: `http://x${API_BASE}`, fetch: mockFetch(routes) }),
    me: m as unknown as Session["me"],
    health: health as unknown as Session["health"],
    profile: (kid
      ? acct(2, "Jason", "kid")
      : acct(1, "Helga", "adult", { isAdmin: true })) as unknown as Session["profile"],
    signOut() {},
    switchProfile() {},
    reload: async () => {},
  };
  const client = newQueryClient();
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <SessionContext.Provider value={session}>
            <Suspense fallback={<p>Loading</p>}>{ui}</Suspense>
            <Here />
          </SessionContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}
