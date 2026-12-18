// Every admin page, at /admin/<path>; the sidebar lists those with a title, in this order.
import { lazy, type ReactNode } from "react";

const Dashboard = lazy(() => import("./pages/dashboard"));
const Attention = lazy(() => import("./pages/attention"));
const Libraries = lazy(() => import("./pages/libraries"));
const Stations = lazy(() => import("./pages/stations"));
const Occasions = lazy(() => import("./pages/occasions"));
const OccasionEdit = lazy(() => import("./pages/occasion-edit"));
const Households = lazy(() => import("./pages/households"));
const Requests = lazy(() => import("./pages/requests"));
const Sso = lazy(() => import("./pages/sso"));
const Tasks = lazy(() => import("./pages/tasks"));
const Logs = lazy(() => import("./pages/logs"));
const Extensions = lazy(() => import("./pages/extensions"));
const ExtensionPage = lazy(() => import("./pages/extension-page"));
const Settings = lazy(() => import("./pages/settings"));
const WhatsNew = lazy(() => import("./pages/whats-new"));

export interface AdminRoute {
  path: string;
  /** The page's heading in the sidebar and the window's title; a sub-page takes its parent's. */
  title: string;
  element: ReactNode;
  /** Listed in the sidebar. */
  nav?: boolean;
}

export const ROUTES: AdminRoute[] = [
  { path: "dashboard", title: "Dashboard", element: <Dashboard />, nav: true },
  { path: "attention", title: "Needs attention", element: <Attention />, nav: true },
  { path: "libraries", title: "Libraries", element: <Libraries />, nav: true },
  { path: "stations", title: "Stations", element: <Stations />, nav: true },
  { path: "occasions", title: "Occasions", element: <Occasions />, nav: true },
  // "new" for an occasion not yet saved.
  { path: "occasions/:id", title: "Occasions", element: <OccasionEdit /> },
  { path: "households", title: "Households", element: <Households />, nav: true },
  { path: "requests", title: "Requests", element: <Requests />, nav: true },
  { path: "sso", title: "Single sign-on", element: <Sso />, nav: true },
  { path: "tasks", title: "Tasks", element: <Tasks />, nav: true },
  { path: "logs", title: "Logs", element: <Logs />, nav: true },
  { path: "extensions", title: "Extensions", element: <Extensions />, nav: true },
  // An extension's own page; its sidebar entries come from the extension, not from here.
  { path: "x/:slug/*", title: "Extensions", element: <ExtensionPage /> },
  { path: "settings", title: "Settings", element: <Settings />, nav: true },
  { path: "whats-new", title: "What’s new", element: <WhatsNew />, nav: true },
];

/** The route a path under /admin shows. */
export const routeOf = (pathname: string) =>
  ROUTES.find((r) => r.path.split("/")[0] === pathname.split("/")[1]);
