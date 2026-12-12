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

// GetHomeV3 is GetHome, each station as stationV3 has it.
func (s *Server) GetHomeV3(ctx context.Context, r api.GetHomeV3RequestObject) (api.GetHomeV3ResponseObject, error) {
	res, err := s.GetHome(ctx, api.GetHomeRequestObject{ProfileId: r.ProfileId, Params: api.GetHomeParams(r.Params)})
	if err != nil {
		return nil, err
	}
	out := api.GetHomeV3200JSONResponse{Rows: []api.HomeRowV3{}}
	for _, row := range res.(api.GetHome200JSONResponse).Rows {
		v := api.HomeRowV3{Kind: row.Kind, Occasion: row.Occasion, Entries: []api.HomeEntryV3{}}
		for _, en := range row.Entries {
			w := api.HomeEntryV3{Item: en.Item, Show: en.Show, ShowProgress: en.ShowProgress, Video: en.Video, WatchState: en.WatchState}
			if en.Station != nil {
				st, err := s.stationV3(ctx, *en.Station)
				if err != nil {
					return nil, err
				}
				w.Station = &st
			}
			v.Entries = append(v.Entries, w)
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
		case en.Video != nil:
			video := toYouTubeVideo(en.Video)
			v.Video = &video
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
