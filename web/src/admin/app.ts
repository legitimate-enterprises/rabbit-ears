// The admin pages, which the app loads on demand for an admin at #/admin/.
import "./style.css";
import type { Api, Schemas } from "../api/client";
import { ApiError, ok } from "../shared/api";
import { h, sub, tag } from "../shared/dom";
import { brand, nameServer } from "../viewer/ui";
export { firstRun } from "./pages/firstRun";
export { dashboard } from "./pages/dashboard";
export { attention } from "./pages/attention";
export { libraries } from "./pages/libraries";
export { stations } from "./pages/stations";
export { occasions } from "./pages/occasions";
export { households } from "./pages/households";
export { sso } from "./pages/sso";
export { tasks } from "./pages/tasks";
export { logs } from "./pages/logs";
export { settings } from "./pages/settings";
export { whatsNew } from "./pages/whatsNew";

export type Ctx = {
  api: Api;
  me: Schemas["Me"];
  health: Schemas["Health"];
  /** The route's segments after its slug: ["new"] for #/admin/occasions/new. */
  path: string[];
  /** Runs fn now and every ms until the page is left. */
  every(fn: () => void, ms: number): void;
  /** Called by the shell when a request fails with 401. */
  signedOut(): void;
  /** Reads the Needs attention count in the nav again. */
  recount(): void;
  /** Shows the server's new name in the sidebar. */
  renamed(name: string): void;
};
export type Page = (ctx: Ctx) => Promise<HTMLElement[]>;

export const adminBrand = () => brand(true, "#/admin", tag("Admin", "admin"));

// The shell's polling, which outlives its page until the shell is left.
const timers: number[] = [];
export const stop = () => timers.splice(0).forEach(clearInterval);

/**
 * Draws the sidebar over routes, each [slug, title, page] at #/admin/<slug>, and returns the
 * render that shows the page the hash names, the first for an unknown one.
 */
export function mount(
  root: HTMLElement,
  base: Pick<Ctx, "api" | "me" | "health" | "signedOut">,
  routes: [string, string, Page][],
) {
  const main = h("main");
  const nav = h("nav", { "aria-label": "Admin" });
  const mark = adminBrand();
  const name = mark.querySelector<HTMLElement>(".name")!;
  let heading = "";
  const retitle = () => (document.title = `${heading} - ${name.textContent} Admin`);
  const renamed = (to: string) => {
    nameServer(to);
    name.textContent = mark.title = to;
    retitle();
  };
  root.replaceChildren(
    h(
      "div.layout",
      h(
        "aside.side",
        mark,
        nav,
        h(
          "div.foot",
          h("div", h("span.dot"), "Online"),
          base.health.development ? h("div", tag("DEVELOPMENT", "warn")) : null,
          sub(`Rabbit Ears ${base.health.version}`),
        ),
        h(
          "button.ib",
          {
            onclick: async () => {
              await base.api.POST("/auth/sign-out");
              base.signedOut();
            },
          },
          "Sign out",
        ),
      ),
      main,
    ),
  );
  // Who's watching locked this browser's device; a pick there unlocks it.
  const locked = () => (location.hash = "#/who");
  // Only an admin acting as themselves may use these pages, as the server requires.
  const switched = () => (location.hash = "#/");
  // Needs attention is in the nav only while something does; the count is read on each poll.
  let current = "";
  let attention = 0;
  const drawNav = () =>
    nav.replaceChildren(
      ...routes
        .filter(([s]) => s !== "attention" || attention > 0)
        .map(([s, t]) =>
          h(
            "a",
            { href: `#/admin/${s}`, "aria-current": s === current ? "page" : undefined },
            t,
            s === "attention" ? tag(String(attention), "warn") : null,
          ),
        ),
    );
  const recount = () =>
    void ok(base.api.GET("/attention"))
      .then((c) => {
        attention = c.identity + c.unstreamable + c.missing + c.failed;
        drawNav();
      })
      // A device signed out, locked or switched off its admin since is told on every page by this
      // poll; else the next one retries.
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) base.signedOut();
        else if (e instanceof ApiError && e.code === "device_locked") locked();
        else if (e instanceof ApiError && e.code === "forbidden") switched();
      });
  // Bumped by every navigation; a page still loading under an older value neither shows nor polls.
  let gen = 0;
  return async () => {
    const mine = ++gen;
    stop();
    // Dialogs sit on the body, outside the page that opened them.
    document.querySelectorAll(".scrim").forEach((e) => e.remove());
    const [, key, ...rest] = location.hash.replace(/^#\//, "").split("/");
    const route = routes.find((r) => r[0] === key);
    const [slug, title, page] = route ?? routes[0];
    current = slug;
    drawNav();
    recount();
    timers.push(window.setInterval(() => document.hidden || recount(), 5000));
    heading = title;
    retitle();
    main.replaceChildren(h("div.skel"), h("div.skel"));
    const ctx: Ctx = {
      ...base,
      path: route ? rest : [],
      recount,
      renamed,
      every: (fn, ms) => void (mine === gen && timers.push(window.setInterval(fn, ms))),
    };
    const load = async () => {
      try {
        const kids = await page(ctx);
        if (mine === gen) main.replaceChildren(...kids);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return base.signedOut();
        if (e instanceof ApiError && e.code === "device_locked") return locked();
        if (mine !== gen) return;
        main.replaceChildren(
          h("p.err", { role: "alert" }, e instanceof Error ? e.message : "Failed to load"),
          h("button.ib", { onclick: load }, "Retry"),
        );
      }
    };
    await load();
  };
}
