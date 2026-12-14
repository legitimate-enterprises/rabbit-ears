// From the page load to a signed-in page: the server's health, then the pages a device without
// a token sees (sign in, an invite, a password reset), then /me, then the routes as the active
// profile. Signing in, out, or as another profile comes back through here.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router";
import { ApiError, ok, type Api, type Schemas } from "@rabbit-ears/core";
import {
  Accept,
  Brand,
  browserApi,
  knowVersion,
  mediaCookie,
  messageOf,
  Reset,
  SignIn,
  titleFor,
  tokens,
} from "@rabbit-ears/web-ui";
import { profileTabs, remembered } from "./device";
import { useToWho, safeThen } from "./hooks/use-to-who";
import { useFollowLive } from "./live";
import { ROUTES } from "./routes";
import { SessionContext, type Me, type Session } from "./session";
import { Gate, Shell, ToAdmin, Shortcuts } from "./shell/shell";

/** Only the page load's own sign-in resumes the remembered profile; a later one picks. */
let pageLoad = true;

/** Makes the next sign-in count as the page load's, as a test that renders the app anew needs. */
export const asPageLoad = () => void (pageLoad = true);

export function Boot({ fetch }: { fetch?: (req: Request) => Promise<Response> }) {
  const api = useMemo(() => browserApi(fetch), [fetch]);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // Bumped by signing in or out, which the token store does not announce.
  const [, setAuth] = useState(0);
  const again = useCallback(() => setAuth((n) => n + 1), []);
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => ok(api.GET("/health")),
    staleTime: Infinity,
    retry: false,
  });
  const token = tokens.get();
  const h = health.data;
  const me = useQuery({
    queryKey: ["me"],
    queryFn: () => ok(api.GET("/me")),
    enabled: !!token && !!h && !h.setupRequired,
    retry: false,
    meta: { live: ["household"] },
  });
  const cookie = useQuery(mediaCookie(api, token));
  useEffect(() => {
    if (!h) return;
    knowVersion(h.version);
    titleFor(h.serverName);
  }, [h]);
  const signedOut = me.error instanceof ApiError && me.error.status === 401;
  useEffect(() => {
    if (!signedOut) return;
    // The token store does not announce the change; the bump draws sign in.
    tokens.set();
    qc.removeQueries({ queryKey: ["me"] });
    again(); // eslint-disable-line react-hooks/set-state-in-effect
  }, [signedOut, qc, again]);

  if (health.isError) return <p>Cannot reach the server: {messageOf(health.error)}</p>;
  if (!h) return null;
  const brand = <Brand name={h.serverName ?? "Rabbit Ears"} />;
  const serverName = h.serverName ?? "Rabbit Ears";
  const toWho = () => (void navigate("/who", { replace: true }), again());
  const join = /^\/join\/([A-Za-z0-9-]+)\/?$/.exec(pathname)?.[1];
  if (join)
    return <Accept api={api} serverName={serverName} brand={brand} code={join} done={toWho} />;
  const reset = /^\/reset\/([^/]*)\/?$/.exec(pathname)?.[1];
  if (reset !== undefined)
    return <Reset api={api} serverName={serverName} brand={brand} token={reset} done={toWho} />;
  if (h.setupRequired)
    return (
      <main className="solo">
        {brand}
        {h.setupFromHere === false ? (
          <p>
            This server is not set up yet. First run must be opened from a device on the server’s
            own network.
          </p>
        ) : (
          <>
            <p>This server is not set up yet. </p>
            <a href="/admin/">Open the admin console</a>
          </>
        )}
      </main>
    );
  if (!token)
    return (
      <SignIn
        api={api}
        serverName={serverName}
        brand={brand}
        canReset={h.passwordReset}
        returnTo="viewer"
        // Signing in for /link returns to it; the signed-in adult is already the active profile.
        // Read from the address, which a single sign-on's return rewrites without the router.
        done={() =>
          location.pathname === "/link"
            ? (void navigate(location.pathname + location.search, { replace: true }), again())
            : toWho()
        }
        invite={(code) => void navigate(`/join/${code}`)}
      />
    );
  if (me.isError && !signedOut) return <p>Cannot reach the server: {messageOf(me.error)}</p>;
  if (!me.data || cookie.isPending) return null;
  return <SignedIn api={api} health={h} me={me.data} again={again} />;
}

function SignedIn({
  api,
  health,
  me,
  again,
}: {
  api: Api;
  health: Schemas["Health"];
  me: Me;
  again: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toWho = useToWho();
  const { pathname } = useLocation();
  const profile = me.profiles.find((p) => p.id === me.activeProfileId) ?? me.account;
  const signOut = useCallback(() => {
    void api.POST("/auth/sign-out").finally(() => {
      tokens.set();
      qc.clear();
      again();
    });
  }, [api, qc, again]);
  const reload = useCallback(async () => {
    await qc.refetchQueries({ queryKey: ["me"] });
    // Who's watching, still mounted as a pick returns from it, must not lock the device again.
    await qc.resetQueries({
      predicate: (q) => !["me", "health", "who-lock"].includes(String(q.queryKey[0])),
    });
  }, [qc]);
  const session: Session = useMemo(
    () => ({
      api,
      me,
      health,
      profile,
      signOut,
      reload,
      switchProfile: () => void navigate(`/who?then=${encodeURIComponent(pathname)}`),
    }),
    [api, me, health, profile, signOut, reload, navigate, pathname],
  );

  // At the page load, the device stays its active profile when its adult chose Remember profile
  // on this browser; otherwise, and on a locked device, Who's watching picks first.
  const atWho = pathname === "/who";
  const started = useRef(false);
  useLayoutEffect(() => {
    const first = !started.current;
    started.current = true;
    if (first && pageLoad && !atWho && pathname !== "/link") {
      pageLoad = false;
      const r = remembered(me.account.id);
      const p = me.profiles.find((x) => x.id === me.activeProfileId && !x.pending && !x.revokedAt);
      if (!r.profile || !p) return toWho();
      // A locked device is reached only by unlocking p, and a PIN not skipped only by entering it.
      if (me.locked || (p.hasPin && !r.skipPin)) return toWho(p.id);
      return;
    }
    pageLoad = false;
    if (me.locked && !atWho) toWho();
  }, [me.locked]); // eslint-disable-line react-hooks/exhaustive-deps

  // A lock or a pick in another tab changes who this one answers as; Who's watching gives way to the pick.
  useEffect(() => {
    profileTabs.onmessage = () => {
      if (location.pathname === "/who") {
        const then = new URLSearchParams(location.search).get("then");
        void navigate(safeThen(then), { replace: true });
      }
      void reload();
    };
    return () => void (profileTabs.onmessage = null);
  }, [navigate, reload]);

  // A preference saved on another device, as hiding kids' content, changes every listing.
  const hides = !!profile.hideKidsContent;
  const seen = useRef(hides);
  useEffect(() => {
    if (seen.current === hides) return;
    seen.current = hides;
    void qc.invalidateQueries();
  }, [hides, qc]);

  // A locked device is told nothing, and Who's watching locks it: the follower stops there and
  // starts again once a pick leaves.
  useFollowLive(api, !me.locked, signOut);

  return (
    <SessionContext.Provider value={session}>
      <Routes>
        <Route element={<Shell />}>
          {ROUTES.filter((r) => !r.bare).map((r) => (
            <Route key={r.key} path={r.path} element={<Gate route={r} />} />
          ))}
        </Route>
        {ROUTES.filter((r) => r.bare).map((r) => (
          <Route key={r.key} path={r.path} element={<Gate route={r} />} />
        ))}
        <Route path="/admin/*" element={<ToAdmin />} />
        <Route path="*" element={<Navigate replace to="/" />} />
      </Routes>
      <Shortcuts />
    </SessionContext.Provider>
  );
}
