import { afterEach, expect, it, vi } from "vitest";
import { getToken, setToken } from "./api";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const cookies = () => {
  const set: string[] = [];
  vi.spyOn(document, "cookie", "set").mockImplementation((v) => void set.push(v));
  return set;
};

it("mirrors the stored token in a cookie sent only under the API, named after the page's port", () => {
  const set = cookies();
  setToken("tok");
  expect(set).toEqual(["rabbit-ears-device-3000=tok; Path=/api/v2; SameSite=Strict"]);
  setToken();
  expect(set[1]).toBe("rabbit-ears-device-3000=; Path=/api/v2; SameSite=Strict; Max-Age=0");
  expect(getToken()).toBeUndefined();
});

it("puts the cookie back when a stored token is read, as a browser may drop it", () => {
  localStorage.setItem("rabbit-ears.admin.token", "kept");
  const set = cookies();
  expect(getToken()).toBe("kept");
  expect(set).toEqual(["rabbit-ears-device-3000=kept; Path=/api/v2; SameSite=Strict"]);
});

it("marks the cookie Secure over https", () => {
  vi.spyOn(window, "location", "get").mockReturnValue({
    ...window.location,
    port: "8478",
    protocol: "https:",
  });
  const set = cookies();
  setToken("tok");
  expect(set).toEqual(["rabbit-ears-device-8478=tok; Path=/api/v2; SameSite=Strict; Secure"]);
});
