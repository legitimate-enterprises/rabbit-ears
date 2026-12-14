import Hls from "hls.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hlsLibrarySupported } from "./device";

const mse = (ok: (t: string) => boolean) => {
  const C = function () {} as unknown as { isTypeSupported: (t: string) => boolean };
  C.isTypeSupported = ok;
  return C;
};
const buffer = (appendBuffer?: unknown, remove?: unknown) =>
  ({ prototype: { appendBuffer, remove } }) as unknown;
const fn = () => {};

const cases: Record<string, Record<string, unknown>> = {
  "no MediaSource": {},
  "MediaSource, h264": { MediaSource: mse((t) => t.includes("avc1")) },
  "MediaSource, av1 only": { MediaSource: mse((t) => t.includes("av01")) },
  "MediaSource, vp9 only": { MediaSource: mse((t) => t.includes("vp09")) },
  "MediaSource, aac audio only": {
    MediaSource: mse((t) => t.startsWith("audio/") && t.includes("mp4a")),
  },
  "MediaSource, flac audio only": { MediaSource: mse((t) => t.includes("fLaC")) },
  "MediaSource, nothing supported": { MediaSource: mse(() => false) },
  "MediaSource without isTypeSupported": { MediaSource: function () {} },
  "ManagedMediaSource only": { ManagedMediaSource: mse(() => true) },
  "ManagedMediaSource preferred over a refusing MediaSource": {
    ManagedMediaSource: mse(() => true),
    MediaSource: mse(() => false),
  },
  "refusing ManagedMediaSource, accepting MediaSource": {
    ManagedMediaSource: mse(() => false),
    MediaSource: mse(() => true),
  },
  "WebKitMediaSource only": { WebKitMediaSource: mse(() => true) },
  "SourceBuffer complete": { MediaSource: mse(() => true), SourceBuffer: buffer(fn, fn) },
  "SourceBuffer without remove": { MediaSource: mse(() => true), SourceBuffer: buffer(fn) },
  "SourceBuffer without appendBuffer": {
    MediaSource: mse(() => true),
    SourceBuffer: buffer(undefined, fn),
  },
  "WebKitSourceBuffer complete": {
    MediaSource: mse(() => true),
    WebKitSourceBuffer: buffer(fn, fn),
  },
  "WebKitSourceBuffer incomplete": { MediaSource: mse(() => true), WebKitSourceBuffer: buffer(fn) },
};

describe("hlsLibrarySupported", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(Object.entries(cases))("matches hls.js: %s", async (_name, globals) => {
    for (const k of [
      "MediaSource",
      "ManagedMediaSource",
      "WebKitMediaSource",
      "SourceBuffer",
      "WebKitSourceBuffer",
    ]) {
      vi.stubGlobal(k, undefined);
    }
    for (const [k, v] of Object.entries(globals)) vi.stubGlobal(k, v);
    expect(await hlsLibrarySupported()).toBe(Hls.isSupported());
  });

  it("is true for a MediaSource that plays h264, so the table is not all false", async () => {
    vi.stubGlobal(
      "MediaSource",
      mse((t) => t.includes("avc1")),
    );
    expect(await hlsLibrarySupported()).toBe(true);
  });
});
