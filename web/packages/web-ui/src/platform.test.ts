// The device cookie <img> requests carry.
import { afterEach, describe, expect, it, vi } from "vitest";
import { deviceCookies, tokens } from "./platform";

const IMAGE_PATHS = ["/api/v2/artwork", "/api/v2/profiles", "/api/v2/accounts", "/api/v2/stations"];

const attrs = (cookie: string) =>
  Object.fromEntries(
    cookie.split("; ").map((part) => {
      const [k, ...v] = part.split("=");
      return [k, v.join("=")];
    }),
  );

describe("deviceCookies", () => {
  it("sets the token on the image routes only, strict, named after the port", () => {
    const set = deviceCookies("tok", { port: "8477", protocol: "http:" }).filter(
      (c) => !c.includes("Max-Age=0"),
    );
    expect(set.map((c) => attrs(c).Path)).toEqual(IMAGE_PATHS);
    for (const c of set) {
      expect(c.startsWith("rabbit-ears-device-8477=tok; ")).toBe(true);
      expect(attrs(c).SameSite).toBe("Strict");
      expect(c).not.toContain("Secure");
      expect(c).not.toContain("Expires");
    }
  });

  it("is Secure on an https page, and named alone on its default port", () => {
    const set = deviceCookies("tok", { port: "", protocol: "https:" });
    for (const c of set) {
      expect(c.startsWith("rabbit-ears-device=")).toBe(true);
      expect(c.split("; ")).toContain("Secure");
    }
  });

  it("drops the whole API's cookie earlier versions set", () => {
    const old = deviceCookies("tok", { port: "", protocol: "http:" }).filter(
      (c) => attrs(c).Path === "/api/v2",
    );
    expect(old).toEqual(["rabbit-ears-device=; Path=/api/v2; SameSite=Strict; Max-Age=0"]);
  });

  it("clears every one of them without a token", () => {
    const cleared = deviceCookies(undefined, { port: "8477", protocol: "https:" });
    expect(cleared.map((c) => attrs(c).Path)).toEqual([...IMAGE_PATHS, "/api/v2"]);
    for (const c of cleared) {
      expect(c.startsWith("rabbit-ears-device-8477=; ")).toBe(true);
      expect(c).toContain("Max-Age=0");
    }
  });
});

describe("tokens", () => {
  afterEach(() => vi.restoreAllMocks());

  it("writes the cookies on sign in and clears them on sign out", () => {
    const written: string[] = [];
    vi.spyOn(Document.prototype, "cookie", "set").mockImplementation((c: string) => {
      written.push(c);
    });
    tokens.set("tok");
    expect(written).toEqual(deviceCookies("tok", location));
    written.length = 0;
    tokens.set();
    expect(written).toEqual(deviceCookies(undefined, location));
    expect(localStorage.length).toBe(0);
  });
});
