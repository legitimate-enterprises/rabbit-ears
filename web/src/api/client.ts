// Typed client for the server's REST API. The types are generated from
// server/api/openapi.yaml into schema.gen.ts by `npm run generate`.
import createClient from "openapi-fetch";
import type { components, paths } from "./schema.gen";

export type { components, paths };
export type Schemas = components["schemas"];

/** A kid's ceilings, lowest first. */
export const MOVIE_RATINGS: Schemas["MovieRating"][] = ["G", "PG", "PG-13", "R", "NC-17"];
export const TV_RATINGS: Schemas["TvRating"][] = [
  "TV-Y",
  "TV-Y7",
  "TV-G",
  "TV-PG",
  "TV-14",
  "TV-MA",
];

export interface ApiOptions {
  /** Device bearer token; omit for public operations such as sign in. */
  token?: string;
  baseUrl?: string;
  fetch?: (req: Request) => Promise<Response>;
}

/** The path every REST route, stream and artwork URL lives under. */
export const API_BASE = "/api/v2";

// Edge and Chrome on iOS name Safari too, and Edge names Chrome, so order matters.
const BROWSERS: [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\/([\d.]+)/, "Edge"],
  [/\b(?:Firefox|FxiOS)\/([\d.]+)/, "Firefox"],
  [/\b(?:Chrome|CriOS)\/([\d.]+)/, "Chrome"],
  [/\b(?:Version\/([\d.]+).*)?Safari\//, "Safari"],
];

type Brand = { brand: string; version: string };

/**
 * "Chrome 158.0.8127.108": the browser and its version. Chromium's user agent
 * states the major alone, so full, its client hint, is preferred when given.
 */
export function browserModel(ua: string, full: Brand[] = []) {
  for (const [re, name] of BROWSERS) {
    const m = re.exec(ua);
    if (!m) continue;
    const version = full.find((b) => b.brand.includes(name))?.version ?? m[1] ?? "";
    return `${name} ${version.replace(/(\.0)+$/, "")}`.trim();
  }
}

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
export const knowVersion = (v: string) => void (version = v);

export function createApi({ token, baseUrl = API_BASE, fetch }: ApiOptions = {}) {
  const api = createClient<paths>({
    baseUrl,
    fetch,
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
  // Every request reports these, so a device's row follows its app through updates.
  api.use({
    onRequest({ request }) {
      const model = browserModel(navigator.userAgent, fullVersions);
      if (version) request.headers.set("X-Client-Version", version);
      if (model) request.headers.set("X-Device-Model", model);
      return request;
    },
  });
  return api;
}

export type Api = ReturnType<typeof createApi>;
