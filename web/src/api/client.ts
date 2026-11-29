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
  [/\bEdg(e|A|iOS)?\//, "Edge"],
  [/\b(Firefox|FxiOS)\//, "Firefox"],
  [/\b(Chrome|CriOS)\//, "Chrome"],
  [/\bSafari\//, "Safari"],
];

export const browserFamily = (ua: string) => BROWSERS.find(([re]) => re.test(ua))?.[1];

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
      const model = browserFamily(navigator.userAgent);
      if (version) request.headers.set("X-Client-Version", version);
      if (model) request.headers.set("X-Device-Model", model);
      return request;
    },
  });
  return api;
}

export type Api = ReturnType<typeof createApi>;
