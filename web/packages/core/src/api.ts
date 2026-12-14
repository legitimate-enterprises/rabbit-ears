// The typed client for the server's REST API, and the glue every client uses
// with it: results unwrapped into values or ApiError. The types are generated
// from server/api/openapi.yaml into schema.gen.ts by `make generate`. Nothing
// here reads platform state; the platform passes in what the client needs.
import createClient from "openapi-fetch";
import type { components, paths } from "./schema.gen";

export type { components, paths };
export type Schemas = components["schemas"];

/** The path every REST route, stream and artwork URL lives under. */
export const API_BASE = "/api/v2";

/** The shortest password the server accepts. */
export const MIN_PASSWORD = 12;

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

/** Where the platform keeps the device's bearer token. */
export interface TokenStore {
  get(): string | undefined;
  /** Stores t, or forgets the token when t is undefined. */
  set(t?: string): void;
}

/** What every request says of the app and device, so a device's row follows its app through updates. */
export interface Identity {
  /** The app's version, which is the server's own once /health has said it. */
  clientVersion?: string;
  /** "Chrome 158.0.8127.108", "iPhone 16". */
  deviceModel?: string;
}

export interface ApiOptions {
  /** Absolute: the server's origin and API_BASE. */
  baseUrl: string;
  /** Read on every request; a request without a token is anonymous, as sign in is. */
  tokens?: Pick<TokenStore, "get">;
  fetch?: (req: Request) => Promise<Response>;
  /** Read on every request. */
  identity?: () => Identity;
}

export function createApi({ baseUrl, tokens, fetch, identity }: ApiOptions) {
  const api = createClient<paths>({ baseUrl, fetch });
  api.use({
    onRequest({ request }) {
      const token = tokens?.get();
      // A caller's own Authorization, as right after a sign in, wins.
      if (token && !request.headers.has("Authorization"))
        request.headers.set("Authorization", `Bearer ${token}`);
      const id = identity?.() ?? {};
      if (id.clientVersion) request.headers.set("X-Client-Version", id.clientVersion);
      if (id.deviceModel) request.headers.set("X-Device-Model", id.deviceModel);
      return request;
    },
  });
  return api;
}

export type Api = ReturnType<typeof createApi>;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly fields: { field: string; message: string }[] = [],
    readonly code?: string,
    /** Seconds from a Retry-After header. */
    readonly retryAfter?: number,
    /** With off_air, when the station's next program starts. */
    readonly resumesAt?: string,
  ) {
    super(message);
  }
}

/** The sign-in message for a 429, rounded up to whole minutes. */
export const tooMany = (x: ApiError) => {
  const n = Math.max(1, Math.ceil((x.retryAfter ?? 60) / 60));
  return `Too many attempts. Try again in ${n} minute${n === 1 ? "" : "s"}.`;
};

export async function ok<T>(
  p: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await p;
  if (response.ok) return data as T;
  const e = error as Partial<Schemas["Error"]> | undefined;
  const fields = e?.fields ?? [];
  const detail = fields.map((f) => `${f.field}: ${f.message}`).join("; ");
  throw new ApiError(
    detail || e?.message || response.statusText || "Request failed",
    response.status,
    fields,
    e?.code,
    Number(response.headers.get("Retry-After")) || undefined,
    e?.resumesAt,
  );
}

export async function paged<T>(
  get: (offset: number) => Promise<{ items: T[]; nextOffset?: number }>,
  from = 0,
): Promise<T[]> {
  const out: T[] = [];
  for (let offset: number | undefined = from; offset !== undefined;) {
    const p = await get(offset);
    out.push(...p.items);
    offset = p.nextOffset;
  }
  return out;
}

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
