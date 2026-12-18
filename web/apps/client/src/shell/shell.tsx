// The frame around every signed-in page: the Watch together banner and the top bar over the
// page, the music bar under it; the player and the forms are drawn bare.
import { useEffect, useState, type ReactNode } from "react";
import { Navigate, Outlet, useLocation, useNavigate, useParams } from "react-router";
import { MiniPlayer } from "../components/mini-player";
import { TogetherBanner } from "../components/together-banner";
import { useSections } from "../hooks/use-sections";
import { command, HelpSheet, SHORTCUT_SECTIONS } from "../keys";
import type { RouteDef } from "../routes";
import { SECTION_KINDS } from "../sections";
import { useSession } from "../session";
import { InBarSlot } from "./in-bar";
import { PageBoundary } from "./page-boundary";
import { TopBar } from "./top-bar";

/** The bar, the page, and what rides along with them. */
export function Shell() {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <>
      <TogetherBanner />
      <InBarSlot.Provider value={slot}>
        <TopBar slot={setSlot} />
        <main className="page">
          <PageBoundary>
            <Outlet />
          </PageBoundary>
        </main>
      </InBarSlot.Provider>
      <MiniPlayer />
    </>
  );
}

/** A page drawn without the bar. */
export function Bare({ children }: { children: ReactNode }) {
  return (
    <main>
      <PageBoundary>{children}</PageBoundary>
    </main>
  );
}

/** Applies a route's rules before its page: moved, adult only, requests off, no such section. */
export function Gate({ route }: { route: RouteDef }) {
  const { profile, me } = useSession();
  const shown = useSections();
  const rest = useParams()["*"];
  if (route.moved) return <Navigate replace to={[route.moved, rest].filter(Boolean).join("/")} />;
  if (route.adult && profile.kind === "kid") return <Navigate replace to="/" />;
  if (route.requests && !me.requests) return <Navigate replace to="/" />;
  if (SECTION_KINDS.includes(route.key) && !shown.has(route.key))
    return <Navigate replace to="/" />;
  return route.bare ? <Bare>{route.element}</Bare> : route.element;
}

/** Answers the app-wide shortcuts; a page that took the key first keeps it. */
export function Shortcuts() {
  const navigate = useNavigate();
  const shown = useSections();
  const [help, setHelp] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const c = e.defaultPrevented ? undefined : command(e);
      if (!c) return;
      e.preventDefault();
      if (c === "back") history.back();
      else if (c === "forward") history.forward();
      else if (c === "help") setHelp(true);
      else if (c === "search") {
        const field = document.querySelector<HTMLInputElement>("input[type=search]");
        if (field) field.select();
        // A page without the top bar, as the player, leaves for Search, whose bar takes the focus.
        else void navigate("/search");
      } else {
        const [section, to] = SHORTCUT_SECTIONS.find(([s]) => s === c)!;
        if (!SECTION_KINDS.includes(section) || shown.has(section)) void navigate(to);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, shown]);
  return help ? <HelpSheet close={() => setHelp(false)} /> : null;
}

/** Where an admin page's address leads from inside the client: out to the admin app. */
export function ToAdmin() {
  const { pathname, search } = useLocation();
  useEffect(() => location.replace(pathname + search), [pathname, search]);
  return null;
}
