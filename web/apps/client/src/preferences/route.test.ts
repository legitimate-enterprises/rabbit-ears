import { describe, expect, it } from "vitest";
import { prefsRoute } from "./route";

describe("prefsRoute", () => {
  it("is Browsing, unpicked, for no section or an unknown one", () => {
    expect(prefsRoute([])).toEqual({ section: "browsing", picked: false });
    expect(prefsRoute(["nonsense", "password"])).toEqual({ section: "browsing", picked: false });
  });

  it("picks each named section", () => {
    for (const s of ["playback", "this-browser", "friends", "household", "account", "whats-new"])
      expect(prefsRoute([s])).toEqual({ section: s, sub: undefined, id: undefined, picked: true });
  });

  it("names the pages a section has, and ignores another section's", () => {
    expect(prefsRoute(["account", "password"]).sub).toBe("password");
    expect(prefsRoute(["account", "pin"]).sub).toBe("pin");
    expect(prefsRoute(["household", "add-kid"]).sub).toBe("add-kid");
    expect(prefsRoute(["household", "add-adult"]).sub).toBe("add-adult");
    expect(prefsRoute(["household", "password"]).sub).toBeUndefined();
    expect(prefsRoute(["account", "add-kid"]).sub).toBeUndefined();
    expect(prefsRoute(["playback", "pin"]).sub).toBeUndefined();
  });

  it("needs a kid's id, and keeps it for that page only", () => {
    expect(prefsRoute(["household", "kid", "abc"])).toEqual({
      section: "household",
      sub: "kid",
      id: "abc",
      picked: true,
    });
    expect(prefsRoute(["household", "kid"]).sub).toBeUndefined();
    expect(prefsRoute(["household", "add-kid", "abc"]).id).toBeUndefined();
  });
});
