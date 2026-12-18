package httpapi_test

import (
	"context"
	"net/url"
	"testing"
	"time"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/item"
	"github.com/rabbitears-media/server/server/internal/tmdb"
)

// discoverSource is titleSource with feeds and a search, and a switch that
// takes TMDB down.
type discoverSource struct {
	titleSource
	feeds    map[string][]tmdb.Title
	searches []tmdb.Title
	down     bool
}

func (f *discoverSource) Feed(_ context.Context, feed string, _ time.Time, _ bool) ([]tmdb.Title, error) {
	if f.down {
		return nil, tmdb.ErrUnavailable
	}
	return f.feeds[feed], nil
}

func (f *discoverSource) SearchTitles(context.Context, string, int) ([]tmdb.Title, int, error) {
	if f.down {
		return nil, 0, tmdb.ErrUnavailable
	}
	return f.searches, 4, nil
}

func (f *discoverSource) MovieTitle(ctx context.Context, id int64) (*tmdb.TitleDetails, error) {
	if f.down {
		return nil, tmdb.ErrUnavailable
	}
	return f.titleSource.MovieTitle(ctx, id)
}

func (e *env) withDiscover() *discoverSource {
	e.t.Helper()
	e.withRequests()
	src := &discoverSource{titleSource: e.svc.Requests.Titles.(titleSource), feeds: map[string][]tmdb.Title{}}
	src.shows[lostID].Seasons = append(src.shows[lostID].Seasons, tmdb.SeasonRef{Number: 3, Name: "Three", Episodes: 7, AirDate: "2026-01-02"})
	e.svc.Discover.Source = src
	return src
}

var discoverPaths = []string{"/discover", "/discover/search?q=dune", "/discover/movies/100", "/discover/shows/200"}

func TestDiscoverKidAndOff(t *testing.T) {
	e := newEnv(t)
	e.withDiscover()
	kid := e.kidDevice(e.plain, e.kid(e.plain, "Kit").Id)
	for _, path := range discoverPaths {
		raw := e.expect(403, "GET", path, kid, nil, nil)
		if errorCode(t, raw) != "forbidden" {
			t.Errorf("%s as a kid: %s", path, raw)
		}
	}
	e.expect(200, "PUT", "/settings", e.admin.token, map[string]any{"serverName": "Den", "requestsEnabled": false}, nil)
	for _, path := range discoverPaths {
		for _, token := range []string{e.plain.token, e.admin.token} {
			raw := e.expect(403, "GET", path, token, nil, nil)
			if errorCode(t, raw) != "requests_off" {
				t.Errorf("%s while off: %s", path, raw)
			}
		}
		raw := e.expect(403, "GET", path, kid, nil, nil)
		if errorCode(t, raw) != "forbidden" {
			t.Errorf("%s as a kid while off: %s", path, raw)
		}
	}
}

func TestSearchDiscoverValidates(t *testing.T) {
	e := newEnv(t)
	e.withDiscover()
	e.expect(400, "GET", "/discover/search?q=", e.plain.token, nil, nil)
	e.expect(400, "GET", "/discover/search", e.plain.token, nil, nil)
	e.expect(400, "GET", "/discover/search?q=dune&page=0", e.plain.token, nil, nil)
	e.expect(400, "GET", "/discover/search?q=dune&page=501", e.plain.token, nil, nil)
	e.expect(400, "GET", "/discover/search?q="+url.QueryEscape("   "), e.plain.token, nil, nil)
	e.expect(400, "GET", "/discover/search?q="+url.QueryEscape(string(make([]byte, 101))), e.plain.token, nil, nil)
	e.expect(200, "GET", "/discover/search?q=dune&page=500", e.plain.token, nil, nil)
}

func TestSearchDiscoverUnavailable(t *testing.T) {
	e := newEnv(t)
	src := e.withDiscover()
	src.down = true
	raw := e.expect(503, "GET", "/discover/search?q=dune", e.plain.token, nil, nil)
	if errorCode(t, raw) != "upstream_unavailable" {
		t.Fatalf("%s", raw)
	}
	e.expect(503, "GET", "/discover", e.plain.token, nil, nil)
	e.expect(503, "GET", "/discover/movies/100", e.plain.token, nil, nil)
}

func TestGetDiscoverShape(t *testing.T) {
	e := newEnv(t)
	src := e.withDiscover()
	e.available(heistID)
	q := e.ask(e.plain.token, duneID)
	src.feeds["trending"] = []tmdb.Title{
		{Kind: "movie", ID: duneID, Name: "Dune", Overview: "Sand.", ReleaseDate: "2021-10-22", PosterPath: "/dune.jpg", BackdropPath: "/dune-wide.jpg"},
		{Kind: "movie", ID: heistID, Name: "Heist"},
	}
	var rows api.DiscoverRows
	e.expect(200, "GET", "/discover", e.plain.token, nil, &rows)
	if len(rows.Rows) != len(tmdb.Feeds) || rows.Rows[0].Id != "trending" || len(rows.Rows[0].Titles) != 2 {
		t.Fatalf("%+v", rows)
	}
	dune, heist := rows.Rows[0].Titles[0], rows.Rows[0].Titles[1]
	if dune.Request == nil || dune.Request.Id != q.Id || !dune.Request.Mine || dune.Request.Status != api.MediaRequestStatusPending || dune.ItemId != nil {
		t.Errorf("%+v", dune)
	}
	if dune.PosterUrl == nil || *dune.PosterUrl != item.ArtURL+"w500/dune.jpg" || dune.BackdropUrl == nil || *dune.BackdropUrl != item.ArtURL+"w1280/dune-wide.jpg" {
		t.Errorf("art %v %v", dune.PosterUrl, dune.BackdropUrl)
	}
	if heist.ItemId == nil || heist.Request != nil || heist.PosterUrl != nil {
		t.Errorf("%+v", heist)
	}
	var other api.DiscoverRows
	e.expect(200, "GET", "/discover", e.admin.token, nil, &other)
	if r := other.Rows[0].Titles[0].Request; r == nil || r.Mine {
		t.Errorf("an admin who did not ask: %+v", r)
	}

	src.movies[duneID].Runtime, src.movies[duneID].Genres = 155, []string{"Science Fiction"}
	var film api.DiscoverDetails
	e.expect(200, "GET", "/discover/movies/100", e.plain.token, nil, &film)
	if film.Kind != api.TitleKindMovie || film.RuntimeMinutes == nil || *film.RuntimeMinutes != 155 || len(film.Genres) != 1 || len(film.Seasons) != 0 ||
		film.Request == nil || film.Request.Id != q.Id {
		t.Errorf("%+v", film)
	}
	var show api.DiscoverDetails
	e.expect(200, "GET", "/discover/shows/200", e.plain.token, nil, &show)
	if show.Kind != api.TitleKindShow || show.Title != "Lost" || len(show.Seasons) != 3 || show.Seasons[2].AirDate == nil || *show.Seasons[2].AirDate != "2026-01-02" ||
		show.Seasons[2].Episodes != 7 {
		t.Errorf("%+v", show)
	}
	e.expect(404, "GET", "/discover/movies/999", e.plain.token, nil, nil)
	e.expect(404, "GET", "/discover/shows/100", e.plain.token, nil, nil)
}
