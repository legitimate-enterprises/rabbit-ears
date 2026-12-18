package httpapi

import (
	"context"
	"strings"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/item"
	"github.com/rabbitears-media/server/server/internal/service"
)

// discoverCaller refuses a kid, as every discovery operation does.
func discoverCaller(ctx context.Context) (service.Caller, error) {
	p := caller(ctx)
	if p.asKid() {
		return service.Caller{}, errForbidden
	}
	return requestCaller(p), nil
}

func toDiscoverTitle(t service.DiscoverTitle) api.DiscoverTitle {
	out := api.DiscoverTitle{Kind: api.TitleKind(t.Kind), TmdbId: t.ID, Title: t.Name, Overview: optStr(t.Overview),
		ReleaseDate: optStr(t.ReleaseDate), PosterUrl: tmdbArt(item.PosterSize, t.PosterPath), BackdropUrl: tmdbArt(item.BackdropSize, t.BackdropPath),
		ItemId: t.Status.ItemID}
	if q := t.Status.Request; q != nil {
		out.Request = &api.DiscoverTitleRequest{Id: q.ID, Status: api.MediaRequestStatus(q.Status), Mine: t.Status.Mine}
	}
	return out
}

func (s *Server) GetDiscover(ctx context.Context, _ api.GetDiscoverRequestObject) (api.GetDiscoverResponseObject, error) {
	who, err := discoverCaller(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := s.svc.Discover.Rows(ctx, who.Profile.ID)
	if err != nil {
		return nil, fromTMDB(err)
	}
	return api.GetDiscover200JSONResponse{Rows: mapAll(rows, func(r service.DiscoverRow) api.DiscoverRow {
		return api.DiscoverRow{Id: r.ID, Titles: mapAll(r.Titles, toDiscoverTitle)}
	})}, nil
}

func (s *Server) SearchDiscover(ctx context.Context, r api.SearchDiscoverRequestObject) (api.SearchDiscoverResponseObject, error) {
	who, err := discoverCaller(ctx)
	if err != nil {
		return nil, err
	}
	q := strings.TrimSpace(r.Params.Q)
	if q == "" {
		return nil, invalid("q", "name something to search for")
	}
	page := or(r.Params.Page, 1)
	titles, pages, err := s.svc.Discover.Search(ctx, who.Profile.ID, q, page)
	if err != nil {
		return nil, fromTMDB(err)
	}
	return api.SearchDiscover200JSONResponse{Titles: mapAll(titles, toDiscoverTitle), Page: page, Pages: pages}, nil
}

func (s *Server) details(ctx context.Context, kind string, tmdbID int64) (api.DiscoverDetails, error) {
	who, err := discoverCaller(ctx)
	if err != nil {
		return api.DiscoverDetails{}, err
	}
	d, err := s.svc.Discover.Details(ctx, who.Profile.ID, kind, tmdbID)
	if err != nil {
		return api.DiscoverDetails{}, fromTMDB(err)
	}
	out := api.DiscoverDetails{Genres: d.Genres, Seasons: mapAll(d.Seasons, func(v service.DiscoverSeason) api.DiscoverSeason {
		return api.DiscoverSeason{Number: v.Number, Name: v.Name, Episodes: v.Episodes, AirDate: optStr(v.AirDate), InLibrary: v.InLibrary, Requested: v.Requested}
	})}
	if out.Genres == nil {
		out.Genres = []string{}
	}
	if d.Runtime > 0 {
		out.RuntimeMinutes = &d.Runtime
	}
	t := toDiscoverTitle(service.DiscoverTitle{Title: d.Title, Status: d.Status})
	out.Kind, out.TmdbId, out.Title, out.Overview, out.ReleaseDate = t.Kind, t.TmdbId, t.Title, t.Overview, t.ReleaseDate
	out.PosterUrl, out.BackdropUrl, out.ItemId, out.Request = t.PosterUrl, t.BackdropUrl, t.ItemId, t.Request
	return out, nil
}

func (s *Server) GetDiscoverMovie(ctx context.Context, r api.GetDiscoverMovieRequestObject) (api.GetDiscoverMovieResponseObject, error) {
	out, err := s.details(ctx, "movie", r.TmdbId)
	return api.GetDiscoverMovie200JSONResponse(out), err
}

func (s *Server) GetDiscoverShow(ctx context.Context, r api.GetDiscoverShowRequestObject) (api.GetDiscoverShowResponseObject, error) {
	out, err := s.details(ctx, "show", r.TmdbId)
	return api.GetDiscoverShow200JSONResponse(out), err
}
