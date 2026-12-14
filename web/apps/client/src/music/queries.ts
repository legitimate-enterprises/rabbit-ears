// What the Music pages read: every album, song and artist of a listing.
import { ok, paged, type Api, type Schemas } from "@rabbit-ears/core";

export const albumsOf = (
  api: Api,
  query: { artistId?: string; sort?: Schemas["MusicAlbumSort"] } = {},
) =>
  paged((offset) =>
    ok(api.GET("/music/albums", { params: { query: { ...query, limit: 200, offset } } })),
  );

export const songsOf = (
  api: Api,
  query: {
    albumId?: string;
    artistId?: string;
    genreId?: string;
    sort?: Schemas["MusicSongSort"];
  } = {},
) =>
  paged((offset) =>
    ok(api.GET("/music/songs", { params: { query: { ...query, limit: 200, offset } } })),
  );

export const artistsOf = (api: Api, genreId?: string) =>
  paged((offset) =>
    ok(api.GET("/music/artists", { params: { query: { genreId, limit: 200, offset } } })),
  );
