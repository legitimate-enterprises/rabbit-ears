import { describe, expect, it } from "vitest";
import { grownDevices, pngSize, requireEnv } from "./checks";

describe("requireEnv", () => {
  it("answers each variable's value", () => {
    expect(requireEnv(["A", "B"], { A: "1", B: "2", C: "3" })).toEqual({ A: "1", B: "2" });
  });

  it("names every variable unset or empty, and where to set them", () => {
    expect(() => requireEnv(["A", "B", "C"], { A: "", C: "3" })).toThrow(
      "make screenshots needs A, B; set them in .envrc.local (see .envrc.local.sample)",
    );
  });
});

describe("pngSize", () => {
  // A PNG's signature and IHDR, 2880 wide and 1800 high.
  const header = (width: number, height: number) => {
    const b = new Uint8Array(24);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const v = new DataView(b.buffer);
    v.setUint32(16, width);
    v.setUint32(20, height);
    return b;
  };

  it("reads width and height, in that order", () => {
    expect(pngSize(header(2880, 1800))).toEqual({ width: 2880, height: 1800 });
  });

  it("reads a header that starts partway into its buffer", () => {
    const b = new Uint8Array(30);
    b.set(header(1206, 2622), 6);
    expect(pngSize(b.subarray(6))).toEqual({ width: 1206, height: 2622 });
  });

  it("refuses what is not a PNG, or too short to say", () => {
    expect(() => pngSize(new TextEncoder().encode("<!doctype html><html></html>"))).toThrow(
      "not a PNG",
    );
    expect(() => pngSize(header(1, 1).subarray(0, 20))).toThrow("not a PNG");
  });
});

describe("grownDevices", () => {
  it("names only the accounts that gained devices", () => {
    expect(grownDevices({ maya: 2, theo: 3, admin: 1 }, { maya: 2, theo: 4, admin: 1 })).toEqual([
      "theo: 3 -> 4",
    ]);
  });

  it("counts an account unseen before as starting at 0", () => {
    expect(grownDevices({}, { maya: 1 })).toEqual(["maya: 0 -> 1"]);
  });

  it("accepts fewer devices", () => {
    expect(grownDevices({ maya: 3 }, { maya: 2 })).toEqual([]);
  });
});
