// The token stays out of cookies; the server sets the one <img> requests carry.
import { afterEach, describe, expect, it, vi } from "vitest";
import { MEDIA_COOKIE_EVERY, mediaCookie, oldDeviceCookies, tokens } from "./platform";

afterEach(() => vi.restoreAllMocks());

describe("tokens", () => {
  it("writes no cookie on sign in or out", () => {
    const set = vi.spyOn(Document.prototype, "cookie", "set");
    tokens.set("tok");
    expect(tokens.get()).toBe("tok");
    tokens.set();
    expect(tokens.get()).toBeUndefined();
    expect(set).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });
});

describe("oldDeviceCookies", () => {
  it("clears every cookie earlier versions set, named after the port", () => {
    expect(oldDeviceCookies({ port: "8477" })).toEqual(
      [
        "/api/v2",
        "/api/v2/artwork",
        "/api/v2/profiles",
        "/api/v2/accounts",
        "/api/v2/stations",
      ].map((p) => `rabbit-ears-device-8477=; Path=${p}; Max-Age=0`),
    );
    expect(oldDeviceCookies({ port: "" })[0]).toBe("rabbit-ears-device=; Path=/api/v2; Max-Age=0");
  });
});

describe("mediaCookie", () => {
  it("asks the server for the cookie only with a token, anew well within its hour", async () => {
    const POST = vi.fn(async () => ({ response: new Response(null, { status: 204 }) }));
    const q = mediaCookie({ POST } as never, "tok");
    expect(q.enabled).toBe(true);
    expect(mediaCookie({ POST } as never, undefined).enabled).toBe(false);
    expect(await q.queryFn()).toBeNull();
    expect(POST).toHaveBeenCalledWith("/auth/media-cookie");
    expect(MEDIA_COOKIE_EVERY).toBeLessThanOrEqual(30 * 60_000);
    expect([q.refetchInterval, q.refetchIntervalInBackground]).toEqual([MEDIA_COOKIE_EVERY, true]);
  });

  it("fails with the server's refusal", async () => {
    const POST = async () => ({
      response: new Response(null, { status: 401 }),
      error: { code: "unauthorized", message: "no" },
    });
    await expect(mediaCookie({ POST } as never, "tok").queryFn()).rejects.toMatchObject({
      status: 401,
    });
  });
});
