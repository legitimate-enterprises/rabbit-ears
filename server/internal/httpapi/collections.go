package httpapi

import (
	"context"
	"mime"
	"path/filepath"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/collection"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// seenCollection finds a collection the active profile may see, else not
// found.
func (s *Server) seenCollection(ctx context.Context, id uid.ID) (*collection.View, error) {
	return s.svc.Collections.Repo().Seen(id, audience(ctx))
}

// shownCollection is seenCollection for browsing, which an adult hiding
// kids' content browses without it.
func (s *Server) shownCollection(ctx context.Context, id uid.ID) (*collection.View, error) {
	return s.svc.Collections.Repo().Seen(id, browse(ctx))
}

func toCollection(v *collection.View) api.Collection {
	return api.Collection{Id: v.ID, Name: v.Name, Overview: optStr(v.Overview), TmdbId: v.TMDBID, MovieCount: v.MovieCount,
		CreatedAt: v.CreatedAt, ModifiedAt: v.ModifiedAt, PosterUrl: optStr(v.Art.Poster), BackdropUrl: optStr(v.Art.Backdrop)}
}

// ListCollections pages by name the collections the active profile may see.
func (s *Server) ListCollections(ctx context.Context, r api.ListCollectionsRequestObject) (api.ListCollectionsResponseObject, error) {
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	a := browse(ctx)
	rows, err := s.svc.Collections.Repo().List(a, limit+1, offset)
	if err != nil {
		return nil, err
	}
	out := api.ListCollections200JSONResponse{}
	if out.Total, err = s.svc.Collections.Repo().Count(a); err != nil {
		return nil, err
	}
	rows, out.NextOffset = window(rows, limit, offset)
	out.Items = mapAll(rows, toCollection)
	return out, nil
}

// GetCollection returns one collection the active profile may see.
func (s *Server) GetCollection(ctx context.Context, r api.GetCollectionRequestObject) (api.GetCollectionResponseObject, error) {
	v, err := s.shownCollection(ctx, r.CollectionId)
	if err != nil {
		return nil, err
	}
	return api.GetCollection200JSONResponse(toCollection(v)), nil
}

// ListCollectionMovies pages the collection's movies the active profile may
// see, in collection order.
func (s *Server) ListCollectionMovies(ctx context.Context, r api.ListCollectionMoviesRequestObject) (api.ListCollectionMoviesResponseObject, error) {
	if _, err := s.shownCollection(ctx, r.CollectionId); err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	ids, err := s.svc.Collections.Repo().Movies(r.CollectionId, browse(ctx), limit+1, offset)
	if err != nil {
		return nil, err
	}
	out := api.ListCollectionMovies200JSONResponse{}
	ids, out.NextOffset = window(ids, limit, offset)
	rows := make([]*item.Item, len(ids))
	for i, id := range ids {
		if rows[i], err = s.svc.Items.Repo().Get(id); err != nil {
			return nil, err
		}
	}
	out.Items, err = s.items(ctx, rows, caller(ctx).asAdmin())
	return out, err
}

// GetCollectionArtwork serves a collection's image, or its first movie's.
func (s *Server) GetCollectionArtwork(ctx context.Context, r api.GetCollectionArtworkRequestObject) (api.GetCollectionArtworkResponseObject, error) {
	v, err := s.shownCollection(ctx, r.CollectionId)
	if err != nil {
		return nil, err
	}
	path, err := s.svc.Collections.Artwork(ctx, &v.Collection, browse(ctx), r.Kind == api.Backdrop)
	if err != nil {
		return nil, err
	}
	f, size, tag, err := openArtwork(path, r.Params.IfNoneMatch)
	if err != nil || f == nil {
		return api.GetCollectionArtwork304Response{Headers: api.GetCollectionArtwork304ResponseHeaders{CacheControl: artworkCache, ETag: tag}}, err
	}
	return api.GetCollectionArtwork200ImageResponse{Body: f, ContentType: mime.TypeByExtension(filepath.Ext(path)), ContentLength: size,
		Headers: api.GetCollectionArtwork200ResponseHeaders{CacheControl: artworkCache, ETag: tag}}, nil
}

// movieCollections names the collections a movie is in that the active
// profile may see.
func (s *Server) movieCollections(ctx context.Context, movieID uid.ID) (*[]api.Collection, error) {
	vs, err := s.svc.Collections.Repo().ForMovie(movieID, browse(ctx))
	out := mapAll(vs, toCollection)
	return &out, err
}
