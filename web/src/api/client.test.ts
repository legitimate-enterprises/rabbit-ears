import { afterEach, describe, expect, it, vi } from "vitest";
import { browserModel, createApi, knowVersion, type Schemas } from "./client";
import { uid } from "./uid";

function recorder(status: number, body: unknown) {
  const seen: Request[] = [];
  const fetch = async (req: Request) => {
    seen.push(req);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { seen, fetch };
}

describe("generated API client", () => {
  it("prefixes /api/v2 and sends the device token", async () => {
    const page: Schemas["LibraryPage"] = { items: [] };
    const { seen, fetch } = recorder(200, page);
    const api = createApi({ token: "tok", baseUrl: "http://server/api/v2", fetch });
    const { data } = await api.GET("/libraries", { params: { query: { limit: 10 } } });
    expect(data?.items).toEqual([]);
    expect(seen[0].url).toBe("http://server/api/v2/libraries?limit=10");
    expect(seen[0].headers.get("Authorization")).toBe("Bearer tok");
  });

  it("surfaces the shared error shape", async () => {
    const err: Schemas["Error"] = { code: "forbidden", message: "not allowed" };
    const { fetch } = recorder(403, err);
    const api = createApi({ baseUrl: "http://server/api/v2", fetch });
    const { error, response } = await api.DELETE("/libraries/{libraryId}", {
      params: { path: { libraryId: uid(1) } },
    });
    expect(response.status).toBe(403);
    expect(error?.code).toBe("forbidden");
  });

  it("sends one capability group alone mid-playback", async () => {
    const { seen, fetch } = recorder(200, {});
    const api = createApi({ token: "t", baseUrl: "http://server/api/v2", fetch });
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

  describe("what each request reports", () => {
    afterEach(() => {
      knowVersion("");
      vi.restoreAllMocks();
    });

    it("sends the version once known and the browser as the model", async () => {
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
      );
      const { seen, fetch } = recorder(200, {});
      const api = createApi({ token: "t", baseUrl: "http://server/api/v2", fetch });
      await api.GET("/me");
      expect(seen[0].headers.get("X-Client-Version")).toBeNull();
      expect(seen[0].headers.get("X-Device-Model")).toBe("Safari 18.1");
      knowVersion("0.29.0");
      await api.GET("/me");
      expect(seen[1].headers.get("X-Client-Version")).toBe("0.29.0");
    });

    it("sends no model for a browser it does not know", async () => {
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Lynx/2.9.0");
      const { seen, fetch } = recorder(200, {});
      await createApi({ baseUrl: "http://server/api/v2", fetch }).GET("/health");
      expect(seen[0].headers.has("X-Device-Model")).toBe(false);
    });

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
    ])("names the browser of %s", (ua, family) => {
      expect(browserModel(ua)?.split(" ")[0]).toBe(family);
    });

    it("states the version, and Chromium's full one over its user agent's major", () => {
      const ua =
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/158.0.0.0 Safari/537.36";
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
});
