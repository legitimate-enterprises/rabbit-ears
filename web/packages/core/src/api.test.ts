import { describe, expect, it } from "vitest";
import { ApiError, browserModel, createApi, ok, paged, tooMany, type Schemas } from "./api";
import { uid } from "./uid";

function recorder(status: number, body: unknown, headers: Record<string, string> = {}) {
  const seen: Request[] = [];
  const fetch = async (req: Request) => {
    seen.push(req);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", ...headers },
    });
  };
  return { seen, fetch };
}

const baseUrl = "http://server/api/v2";

describe("generated API client", () => {
  it("prefixes /api/v2 and sends the token the store holds at each request", async () => {
    const page: Schemas["LibraryPage"] = { items: [] };
    const { seen, fetch } = recorder(200, page);
    let token: string | undefined = undefined;
    const api = createApi({ baseUrl, fetch, tokens: { get: () => token } });
    await api.GET("/libraries", { params: { query: { limit: 10 } } });
    token = "tok";
    const { data } = await api.GET("/libraries", { params: { query: { limit: 10 } } });
    expect(data?.items).toEqual([]);
    expect(seen[0].url).toBe("http://server/api/v2/libraries?limit=10");
    expect(seen[0].headers.has("Authorization")).toBe(false);
    expect(seen[1].headers.get("Authorization")).toBe("Bearer tok");
  });

  it("keeps an Authorization the caller sends", async () => {
    const { seen, fetch } = recorder(200, {});
    const api = createApi({ baseUrl, fetch, tokens: { get: () => "stored" } });
    await api.GET("/me", { headers: { Authorization: "Bearer fresh" } });
    expect(seen[0].headers.get("Authorization")).toBe("Bearer fresh");
  });

  it("surfaces the shared error shape", async () => {
    const err: Schemas["Error"] = { code: "forbidden", message: "not allowed" };
    const { fetch } = recorder(403, err);
    const api = createApi({ baseUrl, fetch });
    const { error, response } = await api.DELETE("/libraries/{libraryId}", {
      params: { path: { libraryId: uid(1) } },
    });
    expect(response.status).toBe(403);
    expect(error?.code).toBe("forbidden");
  });

  it("sends one capability group alone mid-playback", async () => {
    const { seen, fetch } = recorder(200, {});
    const api = createApi({ baseUrl, fetch, tokens: { get: () => "t" } });
    const display: Schemas["DisplayCapabilities"] = {
      width: 1920,
      height: 1080,
      refreshRate: 60,
      hdrFormats: [],
    };
    await api.PUT("/playback/sessions/{sessionId}/display", {
      params: { path: { sessionId: uid(7) } },
      body: display,
    });
    expect(seen[0].method).toBe("PUT");
    expect(seen[0].url).toBe(`http://server/api/v2/playback/sessions/${uid(7)}/display`);
    expect(await seen[0].json()).toEqual(display);
  });

  it("sends the identity the platform states at each request, and nothing it leaves out", async () => {
    const { seen, fetch } = recorder(200, {});
    let version: string | undefined = undefined;
    const api = createApi({
      baseUrl,
      fetch,
      identity: () => ({ clientVersion: version, deviceModel: "Safari 18.1" }),
    });
    await api.GET("/me");
    version = "0.29.0";
    await api.GET("/me");
    expect(seen[0].headers.get("X-Client-Version")).toBeNull();
    expect(seen[0].headers.get("X-Device-Model")).toBe("Safari 18.1");
    expect(seen[1].headers.get("X-Client-Version")).toBe("0.29.0");
  });
});

describe("ok", () => {
  const api = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    createApi({ baseUrl, fetch: recorder(status, body, headers).fetch });

  it("answers the data of a success", async () => {
    expect(await ok(api(200, { version: "1.0.0" }).GET("/health"))).toEqual({ version: "1.0.0" });
  });

  it("throws ApiError with the fields, code and Retry-After of a failure", async () => {
    const e = await ok(
      api(
        429,
        {
          code: "rate_limited",
          message: "slow down",
          fields: [{ field: "email", message: "bad" }],
        },
        { "Retry-After": "90" },
      ).GET("/health"),
    ).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    const x = e as ApiError;
    expect([x.status, x.code, x.retryAfter, x.message]).toEqual([
      429,
      "rate_limited",
      90,
      "email: bad",
    ]);
    expect(tooMany(x)).toBe("Too many attempts. Try again in 2 minutes.");
  });
});

it("paged reads every page in order", async () => {
  const pages: Record<number, { items: number[]; nextOffset?: number }> = {
    0: { items: [1, 2], nextOffset: 2 },
    2: { items: [3] },
  };
  expect(await paged(async (o) => pages[o])).toEqual([1, 2, 3]);
});

it("paged reads on from a given offset, following the offsets the pages give", async () => {
  const pages: Record<number, { items: number[]; nextOffset?: number }> = {
    2: { items: [3, 4], nextOffset: 4 },
    4: { items: [5] },
  };
  expect(await paged(async (o) => pages[o], 2)).toEqual([3, 4, 5]);
});

describe("browserModel", () => {
  it.each([
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Chrome",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
      "Edge",
    ],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0", "Firefox"],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
      "Chrome",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      "Safari",
    ],
    ["Mozilla/5.0 (darwin) AppleWebKit/537.36 (KHTML, like Gecko) jsdom/26.0.0", undefined],
    ["Lynx/2.9.0", undefined],
  ])("names the browser of %s", (ua, family) => {
    expect(browserModel(ua)?.split(" ")[0]).toBe(family);
  });

  it("states the version, and Chromium's full one over its user agent's major", () => {
    const ua = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/158.0.0.0 Safari/537.36";
    expect(browserModel(ua)).toBe("Chrome 158");
    const full = [
      { brand: "Not A Brand", version: "99.0.0.0" },
      { brand: "Chromium", version: "158.0.8127.1" },
      { brand: "Google Chrome", version: "158.0.8127.108" },
    ];
    expect(browserModel(ua, full)).toBe("Chrome 158.0.8127.108");
    expect(browserModel("Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Safari/604.1")).toBe("Safari");
  });
});
