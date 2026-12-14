// From the page load to an admin page: the server's health, first run on a server not set up,
// sign in, then /me, which must be an admin acting as themselves.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, Route, Routes, useNavigate } from "react-router";
import { ApiError, ok } from "@rabbit-ears/core";
import {
  Brand,
  browserApi,
  knowVersion,
  mediaCookie,
  messageOf,
  SignIn,
  tokens,
} from "@rabbit-ears/web-ui";
import FirstRunPage from "./pages/first-run";
import { ROUTES } from "./routes";
import { leave, SessionContext, toClient, toWho, type AdminSession } from "./session";
import { Layout } from "./shell/layout";

export function Boot({ fetch }: { fetch?: (req: Request) => Promise<Response> }) {
  const api = useMemo(() => browserApi(fetch), [fetch]);
  const qc = useQueryClient();
  const navigate = useNavigate();
  // Bumped by signing in or out, which the token store does not announce.
  const [, setAuth] = useState(0);
  const again = useCallback(() => setAuth((n) => n + 1), []);
  const health = useQuery({ queryKey: ["health"], queryFn: () => ok(api.GET("/health")) });
  const token = tokens.get();
  const h = health.data;
  const me = useQuery({
    queryKey: ["me"],
    queryFn: () => ok(api.GET("/me")),
    enabled: !!token && !!h && !h.setupRequired,
  });
  const cookie = useQuery(mediaCookie(api, token));
  useEffect(() => void (h && knowVersion(h.version)), [h]);
  const signedOut = me.error instanceof ApiError && me.error.status === 401;
  useEffect(() => {
    if (!signedOut) return;
    // The token store does not announce the change; the bump draws sign in.
    tokens.set();
    qc.removeQueries({ queryKey: ["me"] });
    again(); // eslint-disable-line react-hooks/set-state-in-effect
  }, [signedOut, qc, again]);
  const m = me.data;
  // Only an admin acting as themselves may use these pages, as the server requires.
  const allowed = !!m && m.account.isAdmin && m.activeProfileId === m.account.id;
  useEffect(() => {
    if (!m) return;
    if (m.locked) toWho();
    else if (!allowed) toClient();
  }, [m, allowed]);
  const signOut = useCallback(() => {
    void api.POST("/auth/sign-out").finally(() => {
      tokens.set();
      qc.clear();
      again();
    });
  }, [api, qc, again]);
  const session = useMemo<AdminSession | undefined>(
    () => (m && h ? { api, me: m, health: h, signOut } : undefined),
    [api, m, h, signOut],
  );

  if (health.isError) return <p>Cannot reach the server: {messageOf(health.error)}</p>;
  if (!h) return null;
  const serverName = h.serverName ?? "Rabbit Ears";
  if (h.setupRequired) return <FirstRunPage api={api} health={h} />;
  if (!token)
    return (
      <SignIn
        api={api}
        serverName={serverName}
        brand={<Brand name={serverName} to={false} />}
        canReset={h.passwordReset}
        returnTo="admin"
        // A single sign-on's return rewrites the address to the admin page it began on.
        done={() => {
          void navigate(location.pathname.replace(/^\/admin/, "") + location.search, {
            replace: true,
          });
          again();
        }}
        invite={(code) => leave.to(`/join/${code}`)}
      />
    );
  if (me.isError && !signedOut) return <p>Cannot reach the server: {messageOf(me.error)}</p>;
  if (!session || m!.locked || !allowed || cookie.isPending) return null;
  return (
    <SessionContext.Provider value={session}>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Navigate replace to="/dashboard" />} />
          {ROUTES.map((r) => (
            <Route key={r.path} path={r.path} element={r.element} />
          ))}
          <Route path="*" element={<Navigate replace to="/dashboard" />} />
        </Route>
      </Routes>
    </SessionContext.Provider>
  );
}
