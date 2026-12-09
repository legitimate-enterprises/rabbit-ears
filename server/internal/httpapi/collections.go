package httpapi

import (
	"context"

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

// watched fills in what the active profile has watched of collections, as
// it browses them.
func (s *Server) watched(ctx context.Context, vs ...*collection.View) error {
	return s.svc.Collections.Repo().Watch(actor(ctx), browse(ctx), vs...)
}

func toCollection(v *collection.View) api.Collection {
	return api.Collection{Id: v.ID, Name: v.Name, Overview: optStr(v.Overview), TmdbId: v.TMDBID, MovieCount: v.MovieCount,
		UnwatchedCount: v.Unwatched, InProgress: v.InProgress, CreatedAt: v.CreatedAt, ModifiedAt: v.ModifiedAt, PosterUrl: optStr(v.Art.Poster), BackdropUrl: optStr(v.Art.Backdrop)}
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
	if err = s.watched(ctx, rows...); err != nil {
		return nil, err
	}
	out.Items = mapAll(rows, toCollection)
	return out, nil
}

// GetCollection returns one collection the active profile may see.
func (s *Server) GetCollection(ctx context.Context, r api.GetCollectionRequestObject) (api.GetCollectionResponseObject, error) {
	v, err := s.shownCollection(ctx, r.CollectionId)
	if err != nil {
		return nil, err
	}
	if err = s.watched(ctx, v); err != nil {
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

// movieCollections names the collections a movie is in that the active
// profile may see.
func (s *Server) movieCollections(ctx context.Context, movieID uid.ID) (*[]api.Collection, error) {
	vs, err := s.svc.Collections.Repo().ForMovie(movieID, browse(ctx))
	if err == nil {
		err = s.watched(ctx, vs...)
	}
	out := mapAll(vs, toCollection)
	return &out, err
}
