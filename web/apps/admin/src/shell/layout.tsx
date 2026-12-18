// The admin frame: the sidebar of pages, with Needs attention listed only while something does,
// and the page beside it.
import { Fragment, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { NavLink, Outlet, useLocation } from "react-router";
import { ApiError, ok } from "@rabbit-ears/core";
import { Brand } from "@rabbit-ears/web-ui";
import { POLL_MS } from "../poll";
import { extensionsQuery } from "../extensions";
import { routeOf, ROUTES } from "../routes";
import { toClient, toWho, useAdmin } from "../session";
import { PageBoundary } from "./page-boundary";

/** How often the sidebar asks what needs attention, while the window is in view. */

/**
 * The count beside Needs attention. A page that settles something invalidates
 * ["attention-count"] to read it at once.
 */
function useAttentionCount() {
  const { api, signOut } = useAdmin();
  const count = useQuery({
    queryKey: ["attention-count"],
    queryFn: async () => {
      const c = await ok(api.GET("/attention"));
      return c.identity + c.unstreamable + c.missing + c.failed;
    },
    refetchInterval: POLL_MS,
  });
  // A device signed out, locked or switched off its admin since is told on every page by this
  // poll; else the next one retries.
  const e = count.error;
  useEffect(() => {
    if (!(e instanceof ApiError)) return;
    if (e.status === 401) signOut();
    else if (e.code === "device_locked") toWho();
    else if (e.code === "forbidden") toClient();
  }, [e, signOut]);
  return count.data ?? 0;
}

export function Layout() {
  const { api, health, signOut } = useAdmin();
  const attention = useAttentionCount();
  // A failed read leaves the sidebar without extensions rather than the admin without a sidebar.
  const extensions = useQuery(extensionsQuery(api)).data ?? [];
  const { pathname } = useLocation();
  const name = health.serverName ?? "Rabbit Ears";
  const heading = routeOf(pathname)?.title ?? "";
  useEffect(() => void (document.title = `${heading} - ${name} Admin`), [heading, name]);
  return (
    <div className="layout">
      <aside className="side">
        <Brand name={name}>
          <span className="tag admin">Admin</span>
        </Brand>
        <nav aria-label="Admin">
          {ROUTES.filter((r) => r.nav && (r.path !== "attention" || attention > 0)).map((r) => (
            <Fragment key={r.path}>
              <NavLink to={`/${r.path}`}>
                {r.title}
                {r.path === "attention" ? <span className="tag warn">{attention}</span> : null}
              </NavLink>
              {r.path === "extensions"
                ? extensions.flatMap((e) =>
                    e.nav.map((n) => (
                      <NavLink key={`${e.slug}/${n.path}`} to={`/x/${e.slug}/${n.path}`}>
                        {n.title}
                      </NavLink>
                    )),
                  )
                : null}
            </Fragment>
          ))}
        </nav>
        <div className="foot">
          <div>
            <span className="dot" />
            Online
          </div>
          {health.development ? (
            <div>
              <span className="tag warn">DEVELOPMENT</span>
            </div>
          ) : null}
          <span className="sub">Rabbit Ears {health.version}</span>
        </div>
        <button type="button" className="ib" onClick={signOut}>
          Sign out
        </button>
      </aside>
      <main>
        <PageBoundary>
          <Outlet />
        </PageBoundary>
      </main>
    </div>
  );
}
