import { describe, expect, it } from "vitest";
import { fromLegacyHash } from "./legacy-hash";

describe("fromLegacyHash", () => {
  it.each([
    ["#/", "/", false],
    ["#/movie/abc", "/movie/abc", false],
    ["#/movies?view=collections", "/movies?view=collections", false],
    ["#/preferences/household/kid/k1", "/preferences/household/kid/k1", false],
    ["#/admin", "/admin", true],
    ["#/admin/households", "/admin/households", true],
    ["#/administrator", "/administrator", false],
  ])("moves %s to %s", (hash, path, admin) => {
    expect(fromLegacyHash(hash)).toEqual({ path, admin });
  });

  it.each(["", "#", "#sso=abc", "#sso_error=expired", "#top"])("leaves %j alone", (hash) => {
    expect(fromLegacyHash(hash)).toBeUndefined();
  });
});
