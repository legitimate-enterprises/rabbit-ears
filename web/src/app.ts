import { ApiError, createApi, getToken, ok, setToken } from "./shared/api";
import { knowVersion } from "./api/client";
import { h } from "./shared/dom";
import { avatar, brand, icon, menu, nameServer, opt, placeholder } from "./viewer/ui";
import { watchArt } from "./viewer/artwork";
import type { Ctx, Me } from "./viewer/data";
import { profileTabs, remembered } from "./viewer/device";
import { signIn, accept, reset } from "./viewer/pages/signIn";
import { who } from "./viewer/pages/who";
import { preferences } from "./viewer/pages/preferences";
import { search, personPage } from "./viewer/pages/search";
import { home } from "./viewer/pages/home";
import { grid } from "./viewer/pages/grid";
import { movie, show, season, episode, video } from "./viewer/pages/details";
import { player } from "./viewer/pages/player";
import { link } from "./viewer/pages/link";
import { music, artist, album, nowPlaying } from "./viewer/pages/music";
import { playlist } from "./viewer/pages/playlists";
import { collection } from "./viewer/pages/collections";
import { occasion } from "./viewer/pages/occasion";
import { editStation, newStation, stationPage, stations, tune } from "./viewer/pages/stations";
import { channel, youtube } from "./viewer/pages/youtube";
import { mini, music as musicEngine, resetMusic } from "./viewer/audio";
import { command, helpSheet, SECTIONS } from "./viewer/keys";
import { follow, onLive, type LiveEvent } from "./viewer/live";
import { joinBanner } from "./viewer/together";
import { loadSections, rememberedSections, SECTION_KINDS } from "./viewer/sections";
import { report, reporter } from "./viewer/report";
import type { Page as AdminPage } from "./admin/app";

export interface BootOptions {
  fetch?: (req: Request) => Promise<Response>;
}
/** changed: the kinds of live event a redraw in place answers; null or empty, everything. */
export type Page = (
  ctx: Ctx,
  args: string[],
  query: URLSearchParams,
  changed?: ReadonlySet<Live> | null,
) => Promise<HTMLElement[]>;
type Admin = typeof import("./admin/app");
type Live = LiveEvent["kind"];

interface Route {
  page?: Page;
  /** An admin page at #/admin/<slug>: its title in the admin nav, and itself in the admin module. */
  admin?: [title: string, page: (a: Admin) => AdminPage];
  /** Drawn without the top bar: the player and the forms. */
  bare?: true;
  /** A form only an adult may open; a kid who types one lands on Home. */
  adult?: true;
  /** The top bar's section it belongs to, when it is not a section itself. */
  section?: string;
  /** Where a page that moved now is; its old address, less its first segment, is appended to it. */
  moved?: string;
  /** The kinds of live event that change what it shows; the player follows its own. */
  live?: Live[];
}

const WATCHED: Live[] = ["watch_state", "playback"];
/** What moves a container's rows and Home's watching rows: watching, and a container's progress. */
const PROGRESSED: Live[] = [...WATCHED, "progress"];
/** Every route by its hash's first segment; admin pages by "admin/<slug>", in nav order. */
const ROUTES: Record<string, Route> = {
  home: {
    page: (c, _a, _q, changed) =>
      home(c, !!changed?.size && [...changed].every((k) => PROGRESSED.includes(k))),
    live: [...PROGRESSED, "station", "library"],
  },
  tv: {
    page: (c, _a, q) => grid(c, "tv", q),
    live: [...WATCHED, "station", "playlist", "library"],
  },
  movies: {
    page: (c, _a, q) => grid(c, "movies", q),
    live: [...WATCHED, "station", "playlist", "library"],
  },
  movie: { page: movie, section: "movies", live: [...WATCHED, "watch_together"] },
  collection: { page: collection, section: "movies", live: PROGRESSED },
  occasion: { page: occasion },
  station: { page: stationPage, section: "stations", live: ["station"] },
  stations: { page: stations, live: ["station"] },
  "station-new": { page: adult(newStation), bare: true },
  "station-edit": { page: adult(editStation), bare: true },
  tune: { page: tune, bare: true },
  preferences: { page: (c, a) => preferences(c, a) },
  friends: { moved: "#/preferences/friends" },
  household: { moved: "#/preferences/household" },
  show: { page: show, section: "tv", live: WATCHED },
  season: { page: season, section: "tv", live: WATCHED },
  episode: { page: episode, section: "tv", live: [...WATCHED, "watch_together"] },
  search: { page: search },
  person: { page: personPage },
  music: { page: music, live: ["station", "playlist"] },
  artist: { page: artist, section: "music" },
  album: { page: album, section: "music" },
  "now-playing": { page: nowPlaying, section: "music" },
  playlist: { page: playlist, live: ["playlist", ...PROGRESSED] },
  youtube: { page: youtube, live: [...WATCHED, "station", "playlist"] },
  channel: { page: channel, section: "youtube", live: WATCHED },
  video: { page: video, section: "youtube", live: [...WATCHED, "watch_together"] },
  who: { page: (c, _a, q) => who(c, q), bare: true },
  "add-kid": { moved: "#/preferences/household/add-kid" },
  "add-adult": { moved: "#/preferences/household/add-adult" },
  password: { moved: "#/preferences/account/password" },
  kid: { moved: "#/preferences/household/kid" },
  play: { page: (c, a, q) => player(c, a[0], q), bare: true },
  "admin/dashboard": { admin: ["Dashboard", (a) => a.dashboard] },
  "admin/attention": { admin: ["Needs attention", (a) => a.attention] },
  "admin/libraries": { admin: ["Libraries", (a) => a.libraries] },
  "admin/stations": { admin: ["Stations", (a) => a.stations] },
  "admin/occasions": { admin: ["Occasions", (a) => a.occasions] },
  "admin/households": { admin: ["Households", (a) => a.households] },
  "admin/sso": { admin: ["Single sign-on", (a) => a.sso] },
  "admin/tasks": { admin: ["Tasks", (a) => a.tasks] },
  "admin/logs": { admin: ["Logs", (a) => a.logs] },
  "admin/settings": { admin: ["Settings", (a) => a.settings] },
  "admin/whats-new": { admin: ["What's new", (a) => a.whatsNew] },
};
const routeKey = () => location.hash.replace(/^#\/?/, "").split(/[?/]/)[0] || "home";
/** The kinds of live event the page shown follows; of Preferences, Household alone follows any. */
const following = () =>
  /^#\/preferences\/household\/?$/.test(location.hash)
    ? (["household"] as Live[])
    : ROUTES[routeKey()]?.live;
const atAdmin = () => routeKey() === "admin";
/** Which stylesheet applies: the admin pages' or the viewer's. */
const surface = (s: "admin" | "viewer") => (document.documentElement.dataset.surface = s);
/** Ends the last boot's following, or its admin pages' polling. */
let unfollow = () => {};
/** The sections of the top navigation the server has libraries for; all until it has answered. */
let shown = rememberedSections();
/** Counts boots; a boot overtaken by a later one leaves the screen to it. */
let boots = 0;

/** A route kids may not open lands on Home. */
function adult(p: Page): Page {
  return (c, a, q) => (c.profile.kind === "kid" ? home(c) : p(c, a, q));
}

export async function boot(root: HTMLElement, opts: BootOptions = {}, start = true): Promise<void> {
  const mine = ++boots;
  unfollow();
  resetMusic();
  // The page already mounted stops rendering while this boot loads.
  window.onhashchange = null;
  // Pages end their work on a hashchange, which a boot that replaces them does not send.
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  const token = getToken();
  const api = createApi({ token, fetch: reporter.wrap(opts.fetch) });
  // Only the page load's own boot is a start; signing in, a pick and a reload boot again.
  const again = () => boot(root, opts, false);
  // A lock or a pick in another tab changes who this one answers as; Who's watching gives way to the pick.
  profileTabs.onmessage = () => {
    const then = new URLSearchParams(location.hash.split("?")[1] ?? "").get("then");
    if (/^#\/who\b/.test(location.hash))
      history.replaceState(null, "", then?.startsWith("#/") ? then : "#/");
    void again();
  };
  // Asked when needed: a single sign-on returns to / and is then put back on /link.
  const isLink = () => /^\/link\/?$/.test(location.pathname);
  const join = /^\/join\/([A-Za-z0-9-]+)\/?$/.exec(location.pathname)?.[1];
  const resetToken = /^\/reset\/([^/]*)\/?$/.exec(location.pathname)?.[1];
  const health = await ok(api.GET("/health"));
  if (mine !== boots) return;
  reporter.version = health.version;
  knowVersion(health.version);
  nameServer(health.serverName);
  if (join)
    return (
      surface("viewer"),
      accept(root, {
        api,
        code: join,
        done: () => (history.replaceState(null, "", "/"), (location.hash = "#/who"), again()),
        brand,
      })
    );
  if (resetToken !== undefined)
    return (
      surface("viewer"),
      reset(root, {
        api,
        token: resetToken,
        done: () => (history.replaceState(null, "", "/"), (location.hash = "#/who"), again()),
        brand,
      })
    );
  if (health.setupRequired && health.setupFromHere === false)
    return (
      surface("viewer"),
      void root.replaceChildren(
        h(
          "main.solo",
          brand(),
          h(
            "p",
            "This server is not set up yet. First run must be opened from a device on the server's own network.",
          ),
        ),
      )
    );
  if (health.setupRequired && atAdmin()) {
    const a = await import("./admin/app");
    if (mine !== boots) return;
    surface("admin");
    return a.firstRun(root, { api, fetch: opts.fetch, done: again, brand: a.adminBrand });
  }
  // Each surface's styles take over as it draws, so neither shows in the other's.
  if (health.setupRequired || !token) surface("viewer");
  if (health.setupRequired)
    return void root.replaceChildren(
      h(
        "main.solo",
        brand(),
        h("p", "This server is not set up yet. "),
        h("a", { href: "#/admin" }, "Open the admin console"),
      ),
    );
  if (!token)
    return signIn(root, {
      api,
      // Signing in for /link or an admin page returns to it; the signed-in adult is already the
      // active profile.
      done: () => (isLink() || atAdmin() || (location.hash = "#/who"), again()),
      brand,
      invite: (code) => (history.pushState(null, "", `/join/${code}`), again()),
      canReset: health.passwordReset,
    });
  let me;
  try {
    me = await ok(api.GET("/me"));
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return (setToken(), again());
    throw e;
  }
  if (mine !== boots) return;
  if (atAdmin()) {
    // Only an admin acting as themselves may use the admin pages, as the server requires.
    if (me.account.isAdmin && me.activeProfileId === me.account.id)
      return admin(root, mine, again, { api, me, health, signedOut: () => (setToken(), again()) });
    history.replaceState(null, "", "#/");
  }
  surface("viewer");
  const atWho = /^#\/who\b/.test(location.hash);
  if (start && !atWho && !isLink()) resume(me);
  else if (me.locked && !atWho) toWho();
  // A locked device picks a profile first; the pick boots back to /link.
  if (isLink() && !me.locked) {
    watchArt(document.body, api, placeholder);
    return link(root, {
      api,
      profile: me.profiles.find((p) => p.id === me.activeProfileId) ?? me.account,
      brand,
      code: new URLSearchParams(location.search).get("code") ?? undefined,
      signedOut: () => (setToken(), again()),
    });
  }
  const ctx: Ctx = {
    api,
    me,
    health,
    profile: me.profiles.find((p) => p.id === me.activeProfileId) ?? me.account,
    go: (hash) => (location.hash = hash),
    signOut: () => void api.POST("/auth/sign-out").finally(() => (setToken(), again())),
    switchProfile: () => (location.hash = "#/who"),
    reload: () => void again(),
    cache: new Map(),
  };
  mount(root, ctx);
}

/** Shows the admin pages until the hash leaves #/admin, which boots the viewer again. */
async function admin(
  root: HTMLElement,
  mine: number,
  again: () => void,
  base: Parameters<Admin["mount"]>[1],
) {
  const a = await import("./admin/app");
  if (mine !== boots) return;
  surface("admin");
  watchArt(document.body, base.api);
  window.onkeydown = null;
  unfollow = a.stop;
  const routes = Object.entries(ROUTES).flatMap(([key, r]): [string, string, AdminPage][] =>
    r.admin ? [[key.slice("admin/".length), r.admin[0], r.admin[1](a)]] : [],
  );
  const render = a.mount(root, base, routes);
  window.onhashchange = () => void (atAdmin() ? render() : again());
  void render();
}

/**
 * Puts Who's watching in place of the current page, which a pick returns to;
 * given a profile, Who's watching picks it at once.
 */
const toWho = (pick?: string) =>
  history.replaceState(
    null,
    "",
    `#/who?then=${encodeURIComponent(location.hash || "#/")}${pick ? `&pick=${pick}` : ""}`,
  );

/** At start, stays the device's active profile when its adult chose Remember profile on this browser. */
function resume(me: Me) {
  const r = remembered(me.account.id);
  const p = me.profiles.find((x) => x.id === me.activeProfileId && !x.pending && !x.revokedAt);
  if (!r.profile || !p) return toWho();
  // A locked device is reached only by unlocking p, and a PIN not skipped only by entering it.
  if (me.locked || (p.hasPin && !r.skipPin)) toWho(p.id);
}

function mount(root: HTMLElement, ctx: Ctx) {
  // The body, not root: dialogs are appended to it.
  watchArt(document.body, ctx.api, placeholder);
  resetMusic(ctx);
  const main = h("main");
  let gen = 0;
  // Set for the one render a live update asks for, which redraws in place.
  let quiet = false;
  let changed: Set<Live> | null = new Set();
  let due: ReturnType<typeof setTimeout> | undefined;
  /** Whether redrawing now would take something from under the viewer's hands. */
  const busy = () =>
    !!document.querySelector(".scrim, .selecting, .keysheet, .menu.drop:not([hidden])") ||
    (main.contains(document.activeElement) &&
      /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement!.tagName));
  const quietly = () => {
    if (busy()) return void (due = setTimeout(quietly, 2000));
    // The viewer may have left for a page that is not redrawn, such as the player.
    if (!following()) return;
    quiet = true;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  };
  // A locked device is told nothing; the pick that unlocks it boots again.
  const stop = ctx.me.locked ? () => {} : follow(ctx.api, undefined, ctx.signOut);
  const banner = joinBanner(ctx);
  if (!ctx.me.locked) void banner.refresh();
  const off = onLive((events) => {
    if (!events.length || events.some((e) => e.kind === "watch_together")) void banner.refresh();
    // A reload of everything shown may follow a scan whose event was missed.
    if (!events.length || events.some((e) => e.kind === "library")) ctx.cache.clear();
    if (events.some((e) => e.kind === "library")) void refresh();
    if (!events.length || events.some((e) => e.kind === "household")) void preferences();
    const live = following();
    if (!live || (events.length && !events.some((e) => live.includes(e.kind)))) return;
    if (!events.length) changed = null;
    else for (const e of events) if (live.includes(e.kind)) changed?.add(e.kind);
    // A burst of events is one redraw.
    clearTimeout(due);
    due = setTimeout(quietly, 250);
  });
  shown = rememberedSections();
  // Libraries change with a sign-in, a profile, a scan and a return to the tab; the bar and the page follow.
  const born = boots;
  const refresh = async () => {
    const next = await loadSections(ctx);
    if (born !== boots || [...next].join() === [...shown].join()) return;
    // The redraw would close an open menu or dialog; it asks again once that may have closed.
    if (busy()) return void setTimeout(refresh, 2000);
    shown = next;
    // A page without the bar has nothing to redraw, and a hashchange would end what the player plays.
    if (!ROUTES[routeKey()]?.bare) window.dispatchEvent(new HashChangeEvent("hashchange"));
  };
  // A preference saved on another device takes effect here as the local toggle does: by booting again.
  const preferences = async () => {
    const next = await ctx.api.GET("/me").catch(() => undefined);
    const mine = next?.data?.profiles.find((p) => p.id === next.data.activeProfileId);
    if (born === boots && mine && !!mine.hideKidsContent !== !!ctx.profile.hideKidsContent)
      ctx.reload();
  };
  const back = () => document.visibilityState === "visible" && void refresh();
  document.addEventListener("visibilitychange", back);
  void refresh();
  unfollow = () => (
    stop(),
    off(),
    clearTimeout(due),
    document.removeEventListener("visibilitychange", back)
  );
  const render = async () => {
    const mine = ++gen;
    const inPlace = quiet;
    const kinds = changed;
    quiet = false;
    changed = new Set();
    const [name, ...args] = location.hash.replace(/^#\/?/, "").split("?")[0].split("/");
    const query = new URLSearchParams(location.hash.split("?")[1] ?? "");
    const key = name || "home";
    if (key === "admin") return ctx.reload();
    const route = ROUTES[key];
    const page: Page = route?.page ?? ((c) => home(c));
    // A section the server has no library for is Home.
    if (SECTION_KINDS.includes(key) && !shown.has(key)) return location.replace("#/");
    if (route?.moved) return location.replace([route.moved, ...args].join("/"));
    if (route?.adult && ctx.profile.kind === "kid") return location.replace("#/");
    if (key === "favorites") return location.replace("#/");
    if (inPlace) {
      try {
        const kids = await page(ctx, args, query, kinds);
        if (mine !== gen) return;
        // The viewer may have opened a menu or dialog while the page was read.
        if (busy()) return void (due = setTimeout(quietly, 2000));
        swap(main, dock(root, kids));
      } catch (e) {
        // What is shown stays; only a device signed out leaves.
        if (e instanceof ApiError && e.status === 401) ctx.signOut();
      }
      return;
    }
    document.querySelectorAll(".scrim").forEach((e) => e.remove());
    const bare = !!route?.bare;
    const bar = root.querySelector<HTMLElement>("header.top");
    // Typing searches on: the header holding the focused field stays in place, so it keeps focus.
    if (key === "search" && bar?.contains(document.activeElement)) {
      for (const c of [...root.children]) if (c !== bar && c !== banner.el) c.remove();
      bar.querySelectorAll("a.nav[aria-current]").forEach((a) => a.removeAttribute("aria-current"));
      bar.querySelector(".acts")!.replaceChildren();
      root.append(main);
    } else {
      // The Watch together banner rides above the bar, so never over the player.
      root.replaceChildren(
        ...(bare ? [main] : [banner.el, topbar(ctx, key, query.get("q") ?? ""), main]),
      );
      if (key === "search") root.querySelector<HTMLInputElement>("input[type=search]")?.focus();
    }
    // Music plays on under every page but the full-screen video player.
    const m = musicEngine();
    if (m && (key === "play" || key === "tune")) m.pause();
    else if (m && !bare) root.append(mini(m));
    main.className = bare ? "" : "page";
    main.replaceChildren(h("p.sub", "Loading"));
    try {
      const kids = await page(ctx, args, query);
      if (mine === gen) main.replaceChildren(...dock(root, kids));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return ctx.signOut();
      // Another tab of this browser showed Who's watching, which locks the device they share.
      if (e instanceof ApiError && e.code === "device_locked" && key !== "who") {
        if (mine !== gen) return;
        toWho();
        return render();
      }
      if (mine !== gen) return;
      report(key, e);
      main.replaceChildren(h("p.err", { role: "alert" }, (e as Error).message));
    }
  };
  window.onhashchange = render;
  window.onkeydown = (e) => shortcut(e, root);
  void render();
}

/** Moves a page's top-level .inbar controls, as Select, to the top bar beside search; returns the rest. */
function dock(root: HTMLElement, kids: HTMLElement[]) {
  const inbar = (k: HTMLElement) => k.matches(".inbar");
  root.querySelector("header.top .acts")?.replaceChildren(...kids.filter(inbar));
  return kids.filter((k) => !inbar(k));
}

/** Puts kids in place of main's with every scroll position kept. */
function swap(main: HTMLElement, kids: HTMLElement[]) {
  const strips = [...main.querySelectorAll(".strip")].map((s) => s.scrollLeft);
  const y = window.scrollY;
  main.replaceChildren(...kids);
  main.querySelectorAll(".strip").forEach((s, i) => (s.scrollLeft = strips[i] ?? 0));
  window.scrollTo(0, y);
}

/** Answers the app-wide shortcuts; a page that took the key first keeps it. */
function shortcut(e: KeyboardEvent, root: HTMLElement) {
  const c = e.defaultPrevented ? undefined : command(e);
  if (!c) return;
  e.preventDefault();
  if (c === "back") history.back();
  else if (c === "forward") history.forward();
  else if (c === "help") {
    if (!document.querySelector(".keysheet")) root.append(helpSheet());
  } else if (c === "search") {
    const field = root.querySelector<HTMLInputElement>("input[type=search]");
    if (field) field.select();
    // A page without the top bar, as the player, leaves for Search, whose bar takes the focus.
    else location.hash = "#/search";
  } else {
    const [section, to] = SECTIONS.find(([s]) => s === c)!;
    if (!SECTION_KINDS.includes(section) || shown.has(section)) location.hash = to;
  }
}

function topbar(ctx: Ctx, current: string, q: string) {
  const field = h("input.in", {
    type: "search",
    "aria-label": "Search",
    placeholder: "Search",
    value: q,
  }) as HTMLInputElement;
  const find = () => {
    const q = field.value.trim();
    if (!q) return;
    const to = `#/search?q=${encodeURIComponent(q)}`;
    // Searches typed on replace one another in history.
    if (location.hash.startsWith("#/search")) location.replace(to);
    else ctx.go(to);
  };
  let typing: ReturnType<typeof setTimeout> | undefined;
  field.oninput = () => (clearTimeout(typing), (typing = setTimeout(find, 300)));
  const here = (to: string) => current === to || ROUTES[current]?.section === to;
  const sections = (
    [
      ["home", "Home"],
      ["tv", "TV"],
      ["movies", "Movies"],
      ["music", "Music"],
      ["youtube", "YouTube"],
      ["stations", "Stations"],
    ] as const
  ).filter(([to]) => !SECTION_KINDS.includes(to) || shown.has(to));
  const href = (to: string) => `#/${to === "home" ? "" : to}`;
  // Stands in for the navigation when the bar is too narrow for it.
  const sectionMenu = menu(
    h(
      "button.nav",
      { type: "button" },
      sections.find(([to]) => here(to))?.[1] ?? "Sections",
      icon("down", 16),
    ),
    "Sections",
    sections.map(([to, label]) => opt(label, href(to))),
  );
  sectionMenu.classList.add("secw");
  return h(
    "header.top",
    brand(),
    h(
      "nav",
      { "aria-label": "Library" },
      ...sections.map(([to, label]) =>
        h("a.nav", { href: href(to), "aria-current": here(to) ? "page" : undefined }, label),
      ),
    ),
    sectionMenu,
    h("span.grow"),
    h("span.acts"),
    h(
      "form.search",
      {
        role: "search",
        onsubmit: (e: Event) => {
          e.preventDefault();
          clearTimeout(typing);
          if (field.value.trim()) ctx.go(`#/search?q=${encodeURIComponent(field.value.trim())}`);
        },
      },
      field,
    ),
    profileMenu(ctx),
  );
}

function profileMenu(ctx: Ctx) {
  const adult = ctx.profile.kind === "adult";
  return menu(
    h(
      "button.nav.profile",
      { type: "button" },
      avatar(ctx.profile, 28),
      h("span", ctx.profile.name),
    ),
    "Profile",
    [
      opt("Switch profile", ctx.switchProfile),
      opt("Preferences", "#/preferences"),
      adult && ctx.me.account.isAdmin && opt("Admin", "#/admin"),
      opt("Sign out", ctx.signOut),
    ],
  );
}
