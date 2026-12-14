package httpapi

import (
	"context"
	"errors"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playlist"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/watchstate"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/youtube"
)

// Bulk actions on a selection. Each resolves and checks every item before
// it writes any, so a rejected selection changes nothing.

// PutWatchStates marks a selection watched or unwatched: movies, episodes
// and videos themselves, shows and seasons their episodes, channels their
// videos, collections their movies, playlists what they play.
func (s *Server) PutWatchStates(ctx context.Context, r api.PutWatchStatesRequestObject) (api.PutWatchStatesResponseObject, error) {
	who, err := s.profile(ctx, r.ProfileId)
	if err != nil {
		return nil, err
	}
	a := service.AudienceFor(who)
	var marks []uid.ID
	for _, id := range r.Body.ItemIds {
		it, err := s.visibleTo(a, id)
		if errors.Is(err, errNotFound) {
			var ids []uid.ID
			if ids, err = s.containerItems(who, a, id); err == nil {
				marks = append(marks, ids...)
				continue
			}
		}
		if err != nil {
			return nil, err
		}
		switch it.Kind {
		case item.Movie, item.Episode, item.Video:
			marks = append(marks, it.ID)
		case item.Show:
			eps, err := s.svc.Items.Repo().Episodes(it.ID)
			if err != nil {
				return nil, err
			}
			for _, ep := range eps {
				if ok, err := s.svc.Items.Repo().Visible(ep.ID, a); err != nil {
					return nil, err
				} else if ok {
					marks = append(marks, ep.ID)
				}
			}
		case item.Season:
			eps, err := s.svc.Items.Repo().List(item.Filter{ParentID: &it.ID, Kind: item.Episode, Audience: a, Limit: db.NoLimit})
			if err != nil {
				return nil, err
			}
			for _, ep := range eps {
				marks = append(marks, ep.ID)
			}
		case item.Channel:
			vs, err := s.svc.YouTube.Repo().Videos(youtube.VideoFilter{ChannelID: &it.ID, Limit: db.NoLimit})
			if err != nil {
				return nil, err
			}
			for _, v := range vs {
				marks = append(marks, v.ID)
			}
		default:
			return nil, invalid("itemIds", "only movies, shows, seasons, episodes, channels and videos are watched")
		}
	}
	at := watchedAt(r.Body.At)
	var tell []uid.ID
	err = s.svc.WatchStates.Repo().InTx(func(repo *watchstate.Repo) error {
		for _, id := range marks {
			_, changed, err := saveWatchStateIn(repo, r.ProfileId, id, at, watchstate.Play{}, func(w *watchstate.State) { w.Mark(r.Body.Watched, 0) })
			if err != nil {
				return err
			}
			if changed {
				tell = append(tell, id)
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	for _, id := range tell {
		s.watchStateChanged(r.ProfileId, id)
	}
	return api.PutWatchStates204Response{}, nil
}

// containerItems is what marking the playlist or collection id names marks:
// the items of the playlist's play order, or the movies of the collection,
// as the audience may see them; errNotFound when id names neither, or none
// the profile may see.
func (s *Server) containerItems(who *account.Account, a item.Audience, id uid.ID) ([]uid.ID, error) {
	p, err := s.svc.Playlists.Repo().Get(id)
	if err == nil {
		if _, err := s.svc.Playlists.Access(p, who.ID); err != nil {
			return nil, playlistError(err)
		}
		switch {
		case p.StationOwned:
			return nil, errNotFound
		case p.Kind == playlist.Music:
			return nil, invalid("itemIds", "only movies, shows, seasons, episodes, channels, videos, collections and their playlists are watched")
		}
		rows, err := s.svc.Playlists.Repo().PlayOrder(p.ID, a, -1, 0)
		if err != nil {
			return nil, err
		}
		seen := map[uid.ID]bool{}
		var ids []uid.ID
		for _, r := range rows {
			if !seen[r.ItemID] {
				seen[r.ItemID] = true
				ids = append(ids, r.ItemID)
			}
		}
		return ids, nil
	} else if !errors.Is(err, db.ErrNotFound) {
		return nil, err
	}
	c, err := s.svc.Collections.Repo().Seen(id, a)
	if err != nil {
		return nil, err
	}
	return s.svc.Collections.Repo().Movies(c.ID, a, -1, 0)
}

// markables resolves a selection of movies, shows and channels for an adult
// active on the device, or none of it.
func (s *Server) markables(ctx context.Context, ids []uid.ID) ([]*item.Item, error) {
	out := make([]*item.Item, len(ids))
	for i, id := range ids {
		var err error
		if out[i], err = s.markable(ctx, id, item.Movie, item.Show, item.Channel); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// SetAudiences marks each movie, show and channel of a selection.
func (s *Server) SetAudiences(ctx context.Context, r api.SetAudiencesRequestObject) (api.SetAudiencesResponseObject, error) {
	its, err := s.markables(ctx, r.Body.ItemIds)
	if err != nil {
		return nil, err
	}
	for _, it := range its {
		if err := s.svc.Items.Repo().SetAudience(it.ID, string(r.Body.Audience)); err != nil {
			return nil, err
		}
	}
	return api.SetAudiences204Response{}, nil
}

// SetKidsContents is the retired toggle of a selection.
func (s *Server) SetKidsContents(ctx context.Context, r api.SetKidsContentsRequestObject) (api.SetKidsContentsResponseObject, error) {
	its, err := s.markables(ctx, r.Body.ItemIds)
	if err != nil {
		return nil, err
	}
	for _, it := range its {
		if err := s.toggle(it, r.Body.KidsContent); err != nil {
			return nil, err
		}
	}
	return api.SetKidsContents204Response{}, nil
}

// AddPlaylistEntries appends a selection to a playlist in order; a title of
// several editions named without one takes its default.
func (s *Server) AddPlaylistEntries(ctx context.Context, r api.AddPlaylistEntriesRequestObject) (api.AddPlaylistEntriesResponseObject, error) {
	p, err := s.playlistOf(ctx, r.ProfileId, r.PlaylistId, playlist.Write)
	if err != nil {
		return nil, err
	}
	entries := make([]*playlist.Entry, 0, len(r.Body.Entries))
	for _, in := range r.Body.Entries {
		if (in.ItemId == nil) == (in.CollectionId == nil) {
			return nil, invalid("entries", "name exactly one of itemId and collectionId")
		}
		if in.CollectionId != nil {
			if p.Kind != playlist.Movies || in.EditionId != nil {
				return nil, invalid("entries", service.ErrWrongPlaylistKind.Error())
			}
			v, err := s.seenCollection(ctx, *in.CollectionId)
			if err != nil {
				return nil, err
			}
			entries = append(entries, &playlist.Entry{ID: or(in.Id, uid.ID{}), PlaylistID: p.ID, CollectionID: &v.ID})
			continue
		}
		it, err := s.seen(ctx, *in.ItemId)
		if err != nil {
			return nil, err
		}
		if !service.Holds(p.Kind, it.Kind) {
			return nil, invalid("entries", service.ErrWrongPlaylistKind.Error())
		}
		ed := in.EditionId
		if ed == nil && (it.Kind == item.Movie || it.Kind == item.Episode || it.Kind == item.Song) {
			if d, err := s.svc.Editions.Repo().Default(it.ID); err == nil {
				ed = &d.ID
			}
		} else if ed != nil {
			if e, err := s.svc.Editions.Repo().Get(*ed); err != nil || e.ItemID != it.ID {
				return nil, invalid("entries", service.ErrNotItsEdition.Error())
			}
		}
		e, err := s.svc.Playlists.EntryFor(p, it, ed)
		if errors.Is(err, service.ErrEditionRequired) || errors.Is(err, service.ErrNotItsEdition) {
			return nil, invalid("entries", err.Error())
		} else if err != nil {
			return nil, err
		}
		e.ID = or(in.Id, uid.ID{})
		entries = append(entries, e)
	}
	if err := s.svc.Playlists.Repo().AddEntries(entries, actor(ctx)); err != nil {
		return nil, err
	}
	return api.AddPlaylistEntries204Response{}, nil
}
