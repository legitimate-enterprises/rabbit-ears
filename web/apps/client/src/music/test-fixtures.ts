// Music's mocked API for the component tests: an artist's two albums, four songs, one stream
// per playback session.
import { uid } from "@rabbit-ears/core/uid";
import { calls, json, me, none, page, shell, ts } from "../test-support";

export { calls, json, none, page, ts };

export const album = (id: number, title: string, extra = {}) => ({
  id: uid(id),
  libraryId: uid(3),
  artistId: uid(50),
  artistName: "Radiohead",
  title,
  year: 2007,
  songCount: 4,
  durationMs: 1_000_000,
  lossless: true,
  genres: [{ id: uid(1), name: "Rock" }],
  addedAt: ts,
  ...extra,
});

export const artist = (id: number, name: string) => ({
  id: uid(id),
  libraryId: uid(3),
  name,
  sortName: name,
  albumCount: 9,
  songCount: 112,
  genres: [{ id: uid(1), name: "Rock" }],
  addedAt: ts,
});

export const song = (id: number, title: string) => ({
  id: uid(id),
  libraryId: uid(3),
  albumId: uid(100),
  albumTitle: "In Rainbows",
  albumArtistId: uid(50),
  artistId: uid(50),
  artistName: "Radiohead",
  title,
  trackNumber: id,
  durationMs: 240_000,
  codec: "flac",
  lossless: true,
});
export const SONGS = [
  song(1, "15 Step"),
  song(2, "Bodysnatchers"),
  song(3, "Nude"),
  song(4, "Reckoner"),
];

let sessions = 0;
export const resetSessions = () => void (sessions = 0);
export const stream = () => ({
  sessionId: uid(++sessions),
  entry: {
    position: 0,
    verdict: "direct_play",
    videoAction: "copy",
    audioAction: "copy",
    subtitleAction: "none",
    bad: false,
  },
  streamUrl: `/api/v2/streams/k${sessions}/0/file`,
  streamKind: "file",
  positionMs: 0,
  negotiated: {
    verdict: "direct_play",
    width: 0,
    height: 0,
    bitrate: 900000,
    audioCodec: "flac",
    lossless: true,
  },
  audio: {
    source: {
      codec: "flac",
      lossless: true,
      bitrate: 900000,
      sampleRateHz: 44100,
      channels: 2,
      sizeBytes: 27_000_000,
    },
    delivered: { verdict: "direct_play", codec: "flac", lossless: true },
  },
  rungs: [],
  sidecars: [],
});

export const base = (active = 1) => ({
  ...shell({
    "GET /me": me(active),
    "GET /libraries": page([{ id: uid(3), name: "Music", kind: "music" }]),
  }),
  [`GET /profiles/${uid(1)}/watch-state`]: page([]),
  "GET /genres": page([]),
  "GET /music/albums": (_: unknown, u: URL) =>
    page(
      u.searchParams.get("artistId")
        ? [album(100, "In Rainbows"), album(101, "Kid A", { year: 2000 })]
        : [
            album(100, "In Rainbows"),
            album(102, "Blue Train", {
              artistName: "John Coltrane",
              year: 1958,
              lossless: false,
              genres: [{ id: uid(2), name: "Jazz" }],
              addedAt: "2026-02-01T00:00:00Z",
            }),
          ],
    ),
  [`GET /music/albums/${uid(100)}`]: album(100, "In Rainbows"),
  [`GET /music/artists/${uid(50)}`]: artist(50, "Radiohead"),
  "GET /music/songs": page(SONGS),
  [`GET /profiles/${uid(1)}/music/recently-played`]: page([]),
  [`GET /profiles/${uid(2)}/music/recently-played`]: page([]),
  "GET /music/artists": page([artist(50, "Radiohead")]),
  [`GET /profiles/${uid(1)}/favorites`]: page([]),
  [`GET /profiles/${uid(2)}/favorites`]: page([]),
  [`GET /profiles/${uid(1)}/playlists`]: page([]),
  [`GET /profiles/${uid(2)}/playlists`]: page([]),
  "GET /stations": page([]),
  "POST /playback/sessions": () => stream(),
  [`PUT /playback/sessions/${uid(1)}/position`]: none,
  [`DELETE /playback/sessions/${uid(1)}`]: none,
  [`DELETE /playback/sessions/${uid(2)}`]: none,
});

/** The browser APIs a song's playback reads, which jsdom lacks. */
export function stubBrowser() {
  globalThis.matchMedia = (() => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof matchMedia;
  HTMLMediaElement.prototype.play = async () => {};
  HTMLMediaElement.prototype.pause = () => {};
  Object.defineProperty(navigator, "mediaCapabilities", {
    configurable: true,
    value: { decodingInfo: async () => ({ supported: false }) },
  });
}
