// Joining the server's origin with a path the server sent.
import { describe, expect, it } from "vitest";
import { serverUrl } from "./server-url";

const BASE = "https://media.example:8477";

describe("serverUrl", () => {
  it.each([
    ["/api/v2/artwork/w500/abc.jpg", `${BASE}/api/v2/artwork/w500/abc.jpg`],
    ["/api/v2/streams/k1/0/index.m3u8", `${BASE}/api/v2/streams/k1/0/index.m3u8`],
    ["/api/v2/stations/1/image?v=2", `${BASE}/api/v2/stations/1/image?v=2`],
    // A query or fragment may name anything: it never leaves the path.
    ["/api/v2/x?to=https://evil.com/@a%2F%2Fb", `${BASE}/api/v2/x?to=https://evil.com/@a%2F%2Fb`],
    ["/a#@evil.com", `${BASE}/a#@evil.com`],
  ])("joins %s", (path, url) => {
    expect(serverUrl(BASE, path)).toBe(url);
  });

  it("takes a base with a trailing slash or a path, keeping its origin alone", () => {
    expect(serverUrl(`${BASE}/`, "/a")).toBe(`${BASE}/a`);
    expect(serverUrl(`${BASE}/api/v2`, "/a")).toBe(`${BASE}/a`);
    expect(serverUrl("http://10.0.0.2", "/a")).toBe("http://10.0.0.2/a");
  });

  it.each([
    ["no path", undefined],
    ["null", null],
    ["empty", ""],
    ["no leading slash", "api/v2/artwork/a.jpg"],
    ["user info without a slash", "@evil.com/x"],
    ["absolute https", "https://evil.com/x"],
    ["absolute of the same origin", `${BASE}/api/v2/a.jpg`],
    ["another scheme", "javascript:alert(1)"],
    ["data", "data:image/png;base64,AAAA"],
    ["scheme-relative", "//evil.com/x"],
    ["three slashes", "///evil.com/x"],
    ["slash backslash", "/\\evil.com/x"],
    ["backslash", "\\\\evil.com\\x"],
    ["backslash later in the path", "/api/v2\\..\\x"],
    ["backslash in the query", "/a?b=\\c"],
    ["at sign in the path", "/@evil.com/x"],
    ["at sign later in the path", "/api/v2/a@evil.com"],
    ["double slash later in the path", "/api/v2//evil.com"],
    ["encoded slash", "/%2F%2Fevil.com/x"],
    ["encoded slash, lower case", "/api/%2f%2fevil.com"],
    ["encoded backslash", "/%5Cevil.com"],
    ["encoded at sign", "/%40evil.com"],
    ["encoded dot segment", "/api/v2/%2e%2e/%2E%2E/x"],
    ["encoded control character", "/a%0Ab"],
    ["encoded space", "/a%20b"],
    ["tab", "/\t/evil.com"],
    ["newline", "/\n/evil.com"],
    ["carriage return in the query", "/a?b\r\nc"],
    ["leading space", " /a"],
    ["space in the path", "/a b"],
    ["NUL", "/a\u0000b"],
    ["DEL", "/a\u007fb"],
    ["C1 control", "/a\u0085b"],
    ["no-break space", "/a\u00a0b"],
    ["line separator", "/a\u2028b"],
    ["byte order mark", "\ufeff/a"],
  ])("refuses %s", (_name, path) => {
    expect(serverUrl(BASE, path as string | undefined)).toBeUndefined();
  });

  it.each([
    ["no base", undefined],
    ["an empty base", ""],
    ["a relative base", "/api/v2"],
    ["a base of another scheme", "file:///etc"],
    ["a base with user info", "https://me@media.example"],
  ])("refuses %s", (_name, base) => {
    expect(serverUrl(base as string | undefined, "/a")).toBeUndefined();
  });
});
