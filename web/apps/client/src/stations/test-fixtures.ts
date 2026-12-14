// What the station and YouTube page tests answer with.
import { uid } from "@rabbit-ears/core/uid";
import { item, page, shell, ts } from "../test-support";

export const later = (min: number) => new Date(Date.now() + min * 60000).toISOString();

export const movieItem = (id: number, name: string) => ({
  ...item(id, "movie", { parsedTitle: name }),
  posterUrl: `/api/v2/artwork/w500/${uid(id)}.jpg`,
  backdropUrl: `/api/v2/artwork/w1280/${uid(id)}.jpg`,
});

export const program = (id: number, name: string, startsAt: string, endsAt = later(60)) => ({
  itemId: uid(id),
  editionId: uid(id * 10),
  kind: "movie",
  startsAt,
  endsAt,
  durationMs: Date.parse(endsAt) - Date.parse(startsAt),
  item: movieItem(id, name),
});

export const song = (id: number, title: string, albumId = 5) => ({
  id: uid(id),
  posterUrl: `/api/v2/artwork/w500/${uid(albumId)}.jpg`,
  title,
  artistId: uid(4),
  artistName: "The Hollow Pines",
  libraryId: uid(3),
  albumArtistId: uid(4),
  lossless: true,
  albumId: uid(albumId),
  albumTitle: "Low Country",
  durationMs: 200_000,
  addedAt: ts,
});

export const songProgram = (id: number, title: string, startsAt: string, endsAt = later(3)) => ({
  itemId: uid(id),
  editionId: uid(id * 10),
  kind: "song",
  startsAt,
  endsAt,
  durationMs: 200_000,
  song: song(id, title),
});

export const onNow = (
  now: object = program(30, "The Lantern Keeper", later(-30)),
  next: object = program(31, "Salt and Ember", later(40)),
) => ({ status: "on_air", now, positionMs: 1_800_000, next, upNext: [next] });

export const station = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
  id: uid(id),
  name,
  kind: "movies",
  ownerId: uid(1),
  householdId: uid(1),
  mine: true,
  playlistId: uid(9),
  order: "playlist",
  visibility: "household",
  timing: "hour",
  days: [],
  times: [],
  onAir: onNow(),
  createdAt: ts,
  modifiedAt: ts,
  ...extra,
});

export const playlist = (id: number, name: string, kind = "movies", extra = {}) => ({
  id: uid(id),
  profileId: uid(1),
  access: "owner",
  name,
  kind,
  itemCount: 2,
  durationMs: 0,
  createdAt: ts,
  modifiedAt: ts,
  ...extra,
});

export const channel = (id: number, title: string, extra = {}) => ({
  id: uid(id),
  posterUrl: `/api/v2/artwork/w500/${uid(id)}.jpg`,
  libraryId: uid(5),
  title,
  videoCount: 214,
  unwatchedCount: 12,
  lastVideoOn: new Date().toISOString().slice(0, 10),
  addedAt: ts,
  shownAudience: "adults",
  ...extra,
});

export const video = (id: number, title: string, extra = {}) => ({
  id: uid(id),
  posterUrl: `/api/v2/artwork/w500/${uid(id)}.jpg`,
  libraryId: uid(5),
  channelId: uid(40),
  channelTitle: "Workbench Weekly",
  title,
  durationMs: 42 * 60000,
  publishedOn: new Date().toISOString().slice(0, 10),
  watched: false,
  positionMs: 0,
  addedAt: ts,
  ...extra,
});

/** A server with a YouTube library, which the section needs to be offered at all. */
export const withYouTube = (extra: Record<string, unknown> = {}) =>
  shell({
    "GET /libraries": page([
      { id: uid(1), name: "Movies", kind: "movies" },
      { id: uid(5), name: "YouTube", kind: "youtube" },
    ]),
    ...extra,
  });
