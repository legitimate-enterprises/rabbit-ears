// The browser's side of what core takes injected: where the token lives, what each request says
// of the app and device, and the error reporter's view of the page.
import { API_BASE, browserModel, createApi, type Api, type TokenStore } from "@rabbit-ears/core";
import { Reporter } from "@rabbit-ears/core/report";

/** The localStorage key of the device token, shared by the client and admin apps. */
export const TOKEN_KEY = "rabbit-ears.admin.token";

// The paths of the image routes, the only ones that take the device cookie (openapi.yaml's
// deviceCookie scheme).
const IMAGE_PATHS = ["artwork", "profiles", "accounts", "stations"].map((p) => `${API_BASE}/${p}`);

/**
 * The cookies that copy t for <img>, which cannot send it in a header, or that clear the copy
 * without t. Named after the page's port, as cookies are shared by every port of a host. The
 * whole API's cookie, which earlier versions set, is always cleared.
 */
export function deviceCookies(t: string | undefined, page: Pick<Location, "port" | "protocol">) {
  const name = `rabbit-ears-device${page.port ? `-${page.port}` : ""}`;
  const secure = page.protocol === "https:" ? "; Secure" : "";
  const cookie = (path: string, v?: string) =>
    `${name}=${v ?? ""}; Path=${path}; SameSite=Strict${secure}${v ? "" : "; Max-Age=0"}`;
  return [...IMAGE_PATHS.map((p) => cookie(p, t)), cookie(API_BASE)];
}

const mirror = (t?: string) => {
  for (const c of deviceCookies(t, location)) document.cookie = c;
};

/** The device token in localStorage, shared by the client and admin apps of one origin. */
export const tokens: TokenStore = {
  // Reading it restores its cookie, which a browser may drop on its own.
  get() {
    try {
      const t = localStorage.getItem(TOKEN_KEY) ?? undefined;
      if (t) mirror(t);
      return t;
    } catch {
      return undefined;
    }
  },
  set(t) {
    mirror(t);
    try {
      if (t) localStorage.setItem(TOKEN_KEY, t);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* storage blocked: the session lasts until reload */
    }
  },
};

type Brand = { brand: string; version: string };
// The hint exists in Chromium on a secure origin only, and answers once.
let fullVersions: Brand[] = [];
void (
  navigator as { userAgentData?: { getHighEntropyValues(h: string[]): Promise<unknown> } }
).userAgentData
  ?.getHighEntropyValues(["fullVersionList"])
  .then((v) => (fullVersions = (v as { fullVersionList?: Brand[] }).fullVersionList ?? []))
  .catch(() => {});

/** The server's version, which is this client's, once /health has said it. */
let version = "";

/** Errors that reach the person, sent with the next signed-in request that succeeds. */
export const reporter = new Reporter(undefined, () => navigator.userAgent);
export const report = (context: string, e: unknown) => reporter.report(context, e);

/** Records the server's version, which every later request reports as this app's. */
export function knowVersion(v: string) {
  version = v;
  reporter.version = v;
}

/** Reports what nothing caught. */
export function listen() {
  window.addEventListener("error", (e) => report("uncaught", e.error ?? e.message));
  window.addEventListener("unhandledrejection", (e) => report("unhandled", e.reason));
}

/** The API of the server this page came from, as this browser; fetch stands in for tests. */
export const browserApi = (fetch?: (req: Request) => Promise<Response>): Api =>
  // Absolute so the same code runs under jsdom, where relative URLs do not parse.
  createApi({
    baseUrl: `${location.origin}${API_BASE}`,
    tokens,
    fetch: reporter.wrap(fetch),
    identity: () => ({
      clientVersion: version || undefined,
      deviceModel: browserModel(navigator.userAgent, fullVersions),
    }),
  });

/** What this browser calls itself to the server when it signs in. */
export const deviceName = () =>
  `${/Mac|iPhone|iPad|Win|Linux|Android/.exec(navigator.userAgent)?.[0] ?? "Web"} browser`;

/** Sets the window's title to the server's name, the product's own until it is known. */
export const titleFor = (serverName?: string) => (document.title = serverName || "Rabbit Ears");

/** Whether the page is in view, for core's live-events follower. */
export const documentVisibility = {
  hidden: () => document.visibilityState === "hidden",
  subscribe(changed: () => void) {
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  },
};
