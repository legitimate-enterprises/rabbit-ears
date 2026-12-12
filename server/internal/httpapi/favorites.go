package httpapi

import (
	"context"
	"errors"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/favorite"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
)

// ListFavorites pages a profile's favorites it browses, newest first.
func (s *Server) ListFavorites(ctx context.Context, r api.ListFavoritesRequestObject) (api.ListFavoritesResponseObject, error) {
	who, err := s.profile(ctx, r.ProfileId)
	if err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	rows, err := s.svc.Favorites.Repo().List(r.ProfileId, string(or(r.Params.Kind, "")), service.BrowseAudienceFor(who), limit+1, offset)
	if err != nil {
		return nil, err
	}
	rows, next := window(rows, limit, offset)
	return api.ListFavorites200JSONResponse{Items: mapAll(rows, toFavorite), NextOffset: next}, nil
}

// GetFavorite returns one favorite the profile browses.
func (s *Server) GetFavorite(ctx context.Context, r api.GetFavoriteRequestObject) (api.GetFavoriteResponseObject, error) {
	who, err := s.profile(ctx, r.ProfileId)
	if err != nil {
		return nil, err
	}
	f, err := s.svc.Favorites.Repo().Get(r.ProfileId, r.ItemId, service.BrowseAudienceFor(who))
	if err != nil {
		return nil, err
	}
	return api.GetFavorite200JSONResponse(toFavorite(f)), nil
}

// PutFavorite stars an item, collection or playlist the profile may see.
func (s *Server) PutFavorite(ctx context.Context, r api.PutFavoriteRequestObject) (api.PutFavoriteResponseObject, error) {
	who, err := s.profile(ctx, r.ProfileId)
	if err != nil {
		return nil, err
	}
	at := time.Now().UTC()
	if v := watchedAt(r.Params.At); v != nil {
		at = *v
	}
	a := service.AudienceFor(who)
	repo := s.svc.Favorites.Repo()
	it, err := s.visibleTo(a, r.ItemId)
	switch {
	case err == nil:
		if !favorite.Takes(it.Kind) {
			return nil, invalid("itemId", "a "+it.Kind+" is not a favorite")
		}
		return api.PutFavorite204Response{}, repo.Put(r.ProfileId, r.ItemId, at)
	case !errors.Is(err, errNotFound):
		return nil, err
	}
	// Not an item the profile sees: a playlist it reaches or a collection.
	if p, err := s.svc.Playlists.Repo().Get(r.ItemId); err == nil {
		if _, err := s.svc.Playlists.Access(p, who.ID); err != nil {
			return nil, playlistError(err)
		}
		if p.StationOwned {
			return nil, errNotFound
		}
		return api.PutFavorite204Response{}, repo.PutContainer(favorite.Playlist, r.ProfileId, p.ID, at)
	} else if !errors.Is(err, db.ErrNotFound) {
		return nil, err
	}
	c, err := s.svc.Collections.Repo().Seen(r.ItemId, a)
	if err != nil {
		return nil, err
	}
	return api.PutFavorite204Response{}, repo.PutContainer(favorite.Collection, r.ProfileId, c.ID, at)
}

// DeleteFavorite unstars an item. It reads only the profile, so an unstar
// queued for an item since gone or hidden still succeeds.
func (s *Server) DeleteFavorite(ctx context.Context, r api.DeleteFavoriteRequestObject) (api.DeleteFavoriteResponseObject, error) {
	if _, err := s.profile(ctx, r.ProfileId); err != nil {
		return nil, err
	}
	return api.DeleteFavorite204Response{}, s.svc.Favorites.Repo().Delete(r.ProfileId, r.ItemId, watchedAt(r.Params.At))
}

func toFavorite(f *favorite.Favorite) api.Favorite {
	return api.Favorite{ItemId: f.ItemID, Kind: api.FavoriteKind(f.Kind), CreatedAt: f.CreatedAt}
}
