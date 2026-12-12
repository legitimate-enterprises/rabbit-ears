package httpapi

import (
	"context"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/station"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// GetHome answers the profile's Home rows, each as the profile browses.
func (s *Server) GetHome(ctx context.Context, r api.GetHomeRequestObject) (api.GetHomeResponseObject, error) {
	who, err := s.profile(ctx, r.ProfileId)
	if err != nil {
		return nil, err
	}
	a := service.BrowseAudienceFor(who)
	y, m, d := r.Params.Date.Date()
	var only []string
	if r.Params.Rows != nil {
		only = mapAll(*r.Params.Rows, func(k api.HomeRowKind) string { return string(k) })
	}
	rows, err := s.svc.Home.Home(station.Viewer{ProfileID: who.ID, HouseholdID: caller(ctx).device.HouseholdID, Audience: a},
		time.Date(y, m, d, 0, 0, 0, 0, time.UTC), only)
	if err != nil {
		return nil, err
	}
	out := api.GetHome200JSONResponse{Rows: []api.HomeRow{}}
	for _, row := range rows {
		v, err := s.homeRow(ctx, row, a)
		if err != nil {
			return nil, err
		}
		out.Rows = append(out.Rows, v)
	}
	return out, nil
}

func (s *Server) homeRow(ctx context.Context, row service.HomeRow, a item.Audience) (api.HomeRow, error) {
	out := api.HomeRow{Kind: api.HomeRowKind(row.Kind), Entries: []api.HomeEntry{}}
	if row.Occasion != nil {
		o := toActiveOccasion(*row.Occasion)
		out.Occasion = &o
	}
	var its []*item.Item
	for _, en := range row.Entries {
		if en.Item != nil {
			its = append(its, en.Item)
		}
		if en.Show != nil {
			its = append(its, en.Show)
		}
	}
	conv, err := s.items(ctx, its, caller(ctx).asAdmin())
	if err != nil {
		return out, err
	}
	byID := map[uid.ID]api.Item{}
	for _, v := range conv {
		byID[v.Id] = v
	}
	for _, en := range row.Entries {
		var v api.HomeEntry
		switch {
		case en.Item != nil:
			it := byID[en.Item.ID]
			v.Item = &it
			if en.Show != nil {
				show := byID[en.Show.ID]
				v.Show = &show
			}
			if en.State != nil {
				w := toWatchState(en.State)
				v.WatchState = &w
			}
			if en.Progress != nil {
				p := toShowProgress(en.Progress)
				v.ShowProgress = &p
			}
			if err := s.homeContainer(ctx, en.Container, a, &v); err != nil {
				return out, err
			}
		case en.Video != nil:
			video := toYouTubeVideo(en.Video)
			v.Video = &video
			if err := s.homeContainer(ctx, en.Container, a, &v); err != nil {
				return out, err
			}
		default:
			st, err := s.stationAiring(ctx, en.Station, a, en.Airing)
			if err != nil {
				return out, err
			}
			v.Station = &st
		}
		out.Entries = append(out.Entries, v)
	}
	return out, nil
}

// homeContainer sets the playlist or collection an entry plays in, with the
// profile's progress through it; c nil sets nothing.
func (s *Server) homeContainer(ctx context.Context, c *service.ProgressView, a item.Audience, v *api.HomeEntry) error {
	switch {
	case c == nil:
	case c.Playlist != nil:
		pl, err := s.toPlaylist(ctx, c.Playlist, c.AccountID)
		if err != nil {
			return err
		}
		p := toPlaylistProgress(c)
		v.Playlist, v.PlaylistProgress = &pl, &p
	case c.Collection != nil:
		if err := s.svc.Collections.Repo().Watch(&c.AccountID, a, c.Collection); err != nil {
			return err
		}
		col, p := toCollection(c.Collection), toCollectionProgress(c)
		v.Collection, v.CollectionProgress = &col, &p
	}
	return nil
}
