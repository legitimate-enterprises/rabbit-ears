package httpapi

import (
	"context"
	"errors"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/live"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playlist"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/progress"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// Container progress: a profile's place in a playlist or TMDB collection,
// read through the play order the profile browses.

var errNoProgress = fail(409, api.ErrorCodeConflict, "a music or station playlist keeps no progress")

// progressPlaylist resolves a playlist the profile may play, the audience
// its progress is read for, and whether it keeps progress.
func (s *Server) progressPlaylist(ctx context.Context, profileID, id uid.ID) (item.Audience, bool, error) {
	who, err := s.playlistProfile(ctx, profileID, playlist.Read)
	if err != nil {
		return item.Audience{}, false, err
	}
	p, err := s.playlistOf(ctx, profileID, id, playlist.Read)
	if err != nil {
		return item.Audience{}, false, err
	}
	return service.BrowseAudienceFor(who), service.KeepsProgress(p), nil
}

// progressCollection resolves a collection the profile may see and the
// audience its progress is read for.
func (s *Server) progressCollection(ctx context.Context, profileID, id uid.ID) (item.Audience, error) {
	who, err := s.profile(ctx, profileID)
	if err != nil {
		return item.Audience{}, err
	}
	a := service.BrowseAudienceFor(who)
	_, err = s.svc.Collections.Repo().Seen(id, a)
	return a, err
}

func toPlaylistProgress(v *service.ProgressView) api.PlaylistProgress {
	out := api.PlaylistProgress{PlaylistId: v.ContainerID, Status: api.ContainerProgressStatus(v.Status), Index: v.Index, Count: v.Count,
		StartedAt: v.StartedAt, ChangedAt: v.ChangedAt}
	if v.Row != nil {
		out.EntryId, out.ItemId = v.Row.EntryID, &v.Row.ItemID
	}
	return out
}

func toCollectionProgress(v *service.ProgressView) api.CollectionProgress {
	out := api.CollectionProgress{CollectionId: v.ContainerID, Status: api.ContainerProgressStatus(v.Status), Index: v.Index, Count: v.Count,
		StartedAt: v.StartedAt, ChangedAt: v.ChangedAt}
	if v.Row != nil {
		out.ItemId = &v.Row.ItemID
	}
	return out
}

// progressAt is the instant a client says a move happened, now when nil.
func progressAt(at *time.Time) time.Time {
	if v := watchedAt(at); v != nil {
		return *v
	}
	return time.Now().UTC().Truncate(time.Millisecond)
}

// progressChanged tells the profile its progress through a container moved.
func (s *Server) progressChanged(kind string, profileID, id uid.ID) {
	e := live.Event{Kind: live.Progress, AccountIDs: []uid.ID{profileID}}
	if kind == progress.Collection {
		e.CollectionID = &id
	} else {
		e.PlaylistID = &id
	}
	s.svc.Events.Publish(e)
}

// moveProgress moves the profile's progress through a container as of at,
// telling it when it moved.
func (s *Server) moveProgress(kind string, profileID, id uid.ID, m service.ProgressMove, at time.Time, a item.Audience) (*service.ProgressView, error) {
	v, saved, err := s.svc.Progress.Move(kind, profileID, id, m, at, a)
	if errors.Is(err, service.ErrNotInOrder) {
		return nil, invalid("itemId", "not in the play order")
	}
	if err == nil && saved {
		s.progressChanged(kind, profileID, id)
	}
	return v, err
}

func toMove(in api.ContainerProgressInput) service.ProgressMove {
	return service.ProgressMove{Index: in.Index, ItemID: in.ItemId, Restart: or(in.Restart, false), Skip: or(in.Skip, false)}
}

// clearProgress forgets the profile's progress through a container.
func (s *Server) clearProgress(kind string, profileID, id uid.ID, at *time.Time) error {
	if err := s.svc.Progress.Delete(kind, profileID, id, progressAt(at)); err != nil {
		return err
	}
	s.progressChanged(kind, profileID, id)
	return nil
}

// ListPlaylistProgress pages the profile's progress through playlists.
func (s *Server) ListPlaylistProgress(ctx context.Context, r api.ListPlaylistProgressRequestObject) (api.ListPlaylistProgressResponseObject, error) {
	who, err := s.playlistProfile(ctx, r.ProfileId, playlist.Read)
	if err != nil {
		return nil, err
	}
	all, err := s.svc.Progress.List(progress.Playlist, who.ID, service.BrowseAudienceFor(who))
	if err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	page, next := slicePage(all, limit, offset)
	return api.ListPlaylistProgress200JSONResponse{Items: mapAll(page, toPlaylistProgress), NextOffset: next}, nil
}

// ListCollectionProgress pages the profile's progress through collections.
func (s *Server) ListCollectionProgress(ctx context.Context, r api.ListCollectionProgressRequestObject) (api.ListCollectionProgressResponseObject, error) {
	who, err := s.profile(ctx, r.ProfileId)
	if err != nil {
		return nil, err
	}
	all, err := s.svc.Progress.List(progress.Collection, who.ID, service.BrowseAudienceFor(who))
	if err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	page, next := slicePage(all, limit, offset)
	return api.ListCollectionProgress200JSONResponse{Items: mapAll(page, toCollectionProgress), NextOffset: next}, nil
}

// GetPlaylistProgress reads the profile's progress through a playlist.
func (s *Server) GetPlaylistProgress(ctx context.Context, r api.GetPlaylistProgressRequestObject) (api.GetPlaylistProgressResponseObject, error) {
	a, keeps, err := s.progressPlaylist(ctx, r.ProfileId, r.PlaylistId)
	if err != nil {
		return nil, err
	}
	if !keeps {
		return nil, errNotFound
	}
	v, err := s.svc.Progress.Read(progress.Playlist, r.ProfileId, r.PlaylistId, a)
	if err != nil {
		return nil, err
	}
	return api.GetPlaylistProgress200JSONResponse(toPlaylistProgress(v)), nil
}

// PutPlaylistProgress moves the profile's place in a playlist.
func (s *Server) PutPlaylistProgress(ctx context.Context, r api.PutPlaylistProgressRequestObject) (api.PutPlaylistProgressResponseObject, error) {
	a, keeps, err := s.progressPlaylist(ctx, r.ProfileId, r.PlaylistId)
	if err != nil {
		return nil, err
	}
	if !keeps {
		return nil, errNoProgress
	}
	v, err := s.moveProgress(progress.Playlist, r.ProfileId, r.PlaylistId, toMove(*r.Body), progressAt(r.Body.At), a)
	if err != nil {
		return nil, err
	}
	return api.PutPlaylistProgress200JSONResponse(toPlaylistProgress(v)), nil
}

// DeletePlaylistProgress clears the profile's progress through a playlist.
func (s *Server) DeletePlaylistProgress(ctx context.Context, r api.DeletePlaylistProgressRequestObject) (api.DeletePlaylistProgressResponseObject, error) {
	if _, _, err := s.progressPlaylist(ctx, r.ProfileId, r.PlaylistId); err != nil {
		return nil, err
	}
	if err := s.clearProgress(progress.Playlist, r.ProfileId, r.PlaylistId, r.Params.At); err != nil {
		return nil, err
	}
	return api.DeletePlaylistProgress204Response{}, nil
}

// GetCollectionProgress reads the profile's progress through a collection.
func (s *Server) GetCollectionProgress(ctx context.Context, r api.GetCollectionProgressRequestObject) (api.GetCollectionProgressResponseObject, error) {
	a, err := s.progressCollection(ctx, r.ProfileId, r.CollectionId)
	if err != nil {
		return nil, err
	}
	v, err := s.svc.Progress.Read(progress.Collection, r.ProfileId, r.CollectionId, a)
	if err != nil {
		return nil, err
	}
	return api.GetCollectionProgress200JSONResponse(toCollectionProgress(v)), nil
}

// PutCollectionProgress moves the profile's place in a collection.
func (s *Server) PutCollectionProgress(ctx context.Context, r api.PutCollectionProgressRequestObject) (api.PutCollectionProgressResponseObject, error) {
	a, err := s.progressCollection(ctx, r.ProfileId, r.CollectionId)
	if err != nil {
		return nil, err
	}
	v, err := s.moveProgress(progress.Collection, r.ProfileId, r.CollectionId, toMove(*r.Body), progressAt(r.Body.At), a)
	if err != nil {
		return nil, err
	}
	return api.PutCollectionProgress200JSONResponse(toCollectionProgress(v)), nil
}

// DeleteCollectionProgress clears the profile's progress through a
// collection.
func (s *Server) DeleteCollectionProgress(ctx context.Context, r api.DeleteCollectionProgressRequestObject) (api.DeleteCollectionProgressResponseObject, error) {
	if _, err := s.progressCollection(ctx, r.ProfileId, r.CollectionId); err != nil {
		return nil, err
	}
	if err := s.clearProgress(progress.Collection, r.ProfileId, r.CollectionId, r.Params.At); err != nil {
		return nil, err
	}
	return api.DeleteCollectionProgress204Response{}, nil
}
