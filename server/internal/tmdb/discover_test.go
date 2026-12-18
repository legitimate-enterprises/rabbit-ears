package tmdb

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// stub serves body for every path until status is set to another code, and
// records each request's path and query.
type stub struct {
	mu      sync.Mutex
	status  int
	bodies  map[string]string
	hits    atomic.Int32
	queries []url.Values
	paths   []string
}

func newStub(t *testing.T, bodies map[string]string) (*Client, *stub) {
	t.Helper()
	s := &stub{status: http.StatusOK, bodies: bodies}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.hits.Add(1)
		s.mu.Lock()
		defer s.mu.Unlock()
		s.queries, s.paths = append(s.queries, r.URL.Query()), append(s.paths, r.URL.Path)
		body, ok := s.bodies[r.URL.Path]
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.WriteHeader(s.status)
		if s.status == http.StatusOK {
			_, _ = w.Write([]byte(body))
		}
	}))
	t.Cleanup(srv.Close)
	c := New(Config{Key: "k", BaseURL: srv.URL, CacheDir: t.TempDir()})
	c.sleep = func(context.Context, time.Duration) error { return nil }
	c.lim.gap = 0
	return c, s
}

func (s *stub) set(status int) {
	s.mu.Lock()
	s.status = status
	s.mu.Unlock()
}

// after moves the client's clock d past the real time.
func after(c *Client, d time.Duration) { c.now = func() time.Time { return time.Now().Add(d) } }

const mixedPage = `{"total_pages": 1, "results": [
	{"id": 1, "media_type": "movie", "title": "Film", "overview": "o", "release_date": "2026-01-02", "poster_path": "/p.jpg", "backdrop_path": "/b.jpg"},
	{"id": 2, "media_type": "tv", "name": "Show", "first_air_date": "2025-03-04"},
	{"id": 3, "media_type": "person", "name": "Somebody"}]}`

func TestFeedDropsPeopleAndMapsKinds(t *testing.T) {
	c, s := newStub(t, map[string]string{"/trending/all/week": mixedPage})
	got, err := c.Feed(context.Background(), "trending", time.Now(), false)
	if err != nil {
		t.Fatal(err)
	}
	want := []Title{
		{Kind: "movie", ID: 1, Name: "Film", Overview: "o", ReleaseDate: "2026-01-02", PosterPath: "/p.jpg", BackdropPath: "/b.jpg"},
		{Kind: "show", ID: 2, Name: "Show", ReleaseDate: "2025-03-04"},
	}
	// Both pages return the same body, so each title is listed once per page.
	if !slices.Equal(got, slices.Concat(want, want)) {
		t.Errorf("titles %+v", got)
	}
	if pages := []string{s.queries[0].Get("page"), s.queries[1].Get("page")}; !slices.Equal(pages, []string{"1", "2"}) || len(s.queries) != 2 {
		t.Errorf("pages requested %v", pages)
	}
	if s.queries[0].Get("include_adult") != "false" {
		t.Errorf("query %v", s.queries[0])
	}
}

func TestFeedKindFromTheFeed(t *testing.T) {
	c, _ := newStub(t, map[string]string{"/discover/tv": `{"results": [{"id": 9, "name": "S"}]}`})
	got, err := c.Feed(context.Background(), "popular_shows", time.Now(), false)
	if err != nil || len(got) != 2 || got[0].Kind != "show" || got[0].Name != "S" {
		t.Fatalf("%+v %v", got, err)
	}
	if _, err := c.Feed(context.Background(), "nope", time.Now(), false); err == nil {
		t.Error("unknown feed accepted")
	}
}

func TestFeedUpcomingSendsDates(t *testing.T) {
	c, s := newStub(t, map[string]string{"/discover/movie": `{"results": []}`, "/discover/tv": `{"results": []}`})
	today := time.Date(2026, 12, 17, 0, 0, 0, 0, time.UTC)
	if _, err := c.Feed(context.Background(), "upcoming_movies", today, false); err != nil {
		t.Fatal(err)
	}
	q := s.queries[0]
	if q.Get("primary_release_date.gte") != "2026-12-17" || q.Get("primary_release_date.lte") != "2027-06-15" || q.Get("sort_by") != "popularity.desc" {
		t.Errorf("movies query %v", q)
	}
	if _, err := c.Feed(context.Background(), "upcoming_shows", today, false); err != nil {
		t.Fatal(err)
	}
	if q := s.queries[2]; q.Get("first_air_date.gte") != "2026-12-17" || q.Has("first_air_date.lte") {
		t.Errorf("shows query %v", q)
	}
}

func TestFeedCacheNameIgnoresDate(t *testing.T) {
	c, s := newStub(t, map[string]string{"/discover/movie": `{"results": []}`})
	day := time.Date(2026, 12, 17, 0, 0, 0, 0, time.UTC)
	for _, d := range []time.Time{day, day.AddDate(0, 0, 1)} {
		if _, err := c.Feed(context.Background(), "upcoming_movies", d, false); err != nil {
			t.Fatal(err)
		}
	}
	if n := s.hits.Load(); n != 2 {
		t.Errorf("a new date refetched: %d hits, want the first day's 2 pages", n)
	}
}

func TestFeedServesStaleWhenUnavailable(t *testing.T) {
	c, s := newStub(t, map[string]string{"/trending/all/week": mixedPage})
	first, err := c.Feed(context.Background(), "trending", time.Now(), false)
	if err != nil {
		t.Fatal(err)
	}
	s.set(http.StatusInternalServerError)
	after(c, 48*time.Hour)
	got, err := c.Feed(context.Background(), "trending", time.Now(), false)
	if err != nil || !slices.Equal(got, first) {
		t.Fatalf("stale answer: %+v %v", got, err)
	}
	after(c, 8*24*time.Hour)
	if _, err := c.Feed(context.Background(), "trending", time.Now(), false); !errors.Is(err, ErrUnavailable) {
		t.Errorf("past 7 days: %v", err)
	}
}

func TestFeedServesStaleWhenRateLimited(t *testing.T) {
	c, s := newStub(t, map[string]string{"/trending/all/week": mixedPage})
	if _, err := c.Feed(context.Background(), "trending", time.Now(), false); err != nil {
		t.Fatal(err)
	}
	s.set(http.StatusTooManyRequests)
	after(c, 48*time.Hour)
	if got, err := c.Feed(context.Background(), "trending", time.Now(), false); err != nil || len(got) != 4 {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestFeedDoesNotMaskNotFoundOrUnauthorized(t *testing.T) {
	c, s := newStub(t, map[string]string{"/trending/all/week": mixedPage})
	if _, err := c.Feed(context.Background(), "trending", time.Now(), false); err != nil {
		t.Fatal(err)
	}
	s.set(http.StatusUnauthorized)
	after(c, 48*time.Hour)
	if _, err := c.Feed(context.Background(), "trending", time.Now(), false); !errors.Is(err, ErrUnauthorized) {
		t.Errorf("a rejected key is not an outage: %v", err)
	}
}

func TestFeedRefreshSkipsCache(t *testing.T) {
	c, s := newStub(t, map[string]string{"/trending/all/week": mixedPage})
	for range 2 {
		if _, err := c.Feed(context.Background(), "trending", time.Now(), true); err != nil {
			t.Fatal(err)
		}
	}
	if n := s.hits.Load(); n != 4 {
		t.Fatalf("two refreshes of two pages: %d hits", n)
	}
	if _, err := c.Feed(context.Background(), "trending", time.Now(), false); err != nil || s.hits.Load() != 4 {
		t.Errorf("a plain call after a refresh: %d hits, %v", s.hits.Load(), err)
	}
}

func TestSearchTitlesCachesOneHour(t *testing.T) {
	c, s := newStub(t, map[string]string{"/search/multi": `{"total_pages": 3, "results": [{"id": 1, "media_type": "movie", "title": "Film"}]}`})
	for range 2 {
		titles, pages, err := c.SearchTitles(context.Background(), "film", 2)
		if err != nil || pages != 3 || len(titles) != 1 || titles[0].Kind != "movie" {
			t.Fatalf("%+v %d %v", titles, pages, err)
		}
	}
	if s.hits.Load() != 1 {
		t.Fatalf("same query within the hour: %d hits", s.hits.Load())
	}
	if q := s.queries[0]; q.Get("include_adult") != "false" || q.Get("query") != "film" || q.Get("page") != "2" {
		t.Errorf("query %v", q)
	}
	after(c, 61*time.Minute)
	if _, _, err := c.SearchTitles(context.Background(), "film", 2); err != nil || s.hits.Load() != 2 {
		t.Errorf("after 61 minutes: %d hits, %v", s.hits.Load(), err)
	}
	if _, _, err := c.SearchTitles(context.Background(), "film", 1); err != nil || s.hits.Load() != 3 {
		t.Errorf("another page is another entry: %d hits, %v", s.hits.Load(), err)
	}
}

func TestSearchTitlesStaleWhenUnavailable(t *testing.T) {
	c, s := newStub(t, map[string]string{"/search/multi": `{"results": [{"id": 1, "media_type": "movie", "title": "Film"}]}`})
	if _, _, err := c.SearchTitles(context.Background(), "film", 1); err != nil {
		t.Fatal(err)
	}
	s.set(http.StatusInternalServerError)
	after(c, 2*time.Hour)
	if titles, _, err := c.SearchTitles(context.Background(), "film", 1); err != nil || len(titles) != 1 {
		t.Errorf("%+v %v", titles, err)
	}
	if _, _, err := c.SearchTitles(context.Background(), "other", 1); !errors.Is(err, ErrUnavailable) {
		t.Errorf("nothing cached: %v", err)
	}
}

func TestShowTitleReadsTVDBAndSeasons(t *testing.T) {
	c, s := newStub(t, map[string]string{"/tv/7": `{"id": 7, "name": "Show", "overview": "o", "first_air_date": "2020-01-01",
		"poster_path": "/p.jpg", "episode_run_time": [45, 50], "genres": [{"id": 1, "name": "Drama"}, {"id": 2, "name": "Crime"}],
		"external_ids": {"tvdb_id": 81189},
		"seasons": [{"season_number": 0, "name": "Specials", "episode_count": 3}, {"season_number": 1, "name": "Season 1", "episode_count": 8, "air_date": "2020-01-01"},
			{"season_number": 2, "name": "Season 2", "episode_count": 10}]}`})
	d, err := c.ShowTitle(context.Background(), 7)
	if err != nil {
		t.Fatal(err)
	}
	if d.Kind != "show" || d.Name != "Show" || d.TVDBID != 81189 || d.Runtime != 45 || !slices.Equal(d.Genres, []string{"Drama", "Crime"}) {
		t.Errorf("%+v", d)
	}
	want := []SeasonRef{{Number: 1, Name: "Season 1", Episodes: 8, AirDate: "2020-01-01"}, {Number: 2, Name: "Season 2", Episodes: 10}}
	if !slices.Equal(d.Seasons, want) {
		t.Errorf("seasons %+v", d.Seasons)
	}
	if got := s.queries[0].Get("append_to_response"); got != "external_ids" {
		t.Errorf("append_to_response %q", got)
	}
}

func TestShowTitleWithoutTVDB(t *testing.T) {
	c, _ := newStub(t, map[string]string{"/tv/7": `{"id": 7, "name": "Show", "external_ids": {"tvdb_id": null}}`})
	if d, err := c.ShowTitle(context.Background(), 7); err != nil || d.TVDBID != 0 {
		t.Errorf("%+v %v", d, err)
	}
}

func TestMovieTitle(t *testing.T) {
	c, s := newStub(t, map[string]string{"/movie/5": `{"id": 5, "title": "Film", "release_date": "2026-05-06", "runtime": 101, "backdrop_path": "/b.jpg", "genres": [{"id": 1, "name": "Drama"}]}`})
	d, err := c.MovieTitle(context.Background(), 5)
	if err != nil || d.Kind != "movie" || d.Name != "Film" || d.Runtime != 101 || d.TVDBID != 0 || d.BackdropPath != "/b.jpg" || len(d.Seasons) != 0 {
		t.Fatalf("%+v %v", d, err)
	}
	if s.queries[0].Has("append_to_response") {
		t.Errorf("query %v", s.queries[0])
	}
	if _, err := c.MovieTitle(context.Background(), 6); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown id: %v", err)
	}
}

func TestGetStillFailsWhenUnavailable(t *testing.T) {
	c, s := newStub(t, map[string]string{"/movie/5": `{"id": 5, "title": "Film"}`})
	if _, err := c.Movie(context.Background(), 5); err != nil {
		t.Fatal(err)
	}
	s.set(http.StatusInternalServerError)
	after(c, 25*time.Hour)
	if _, err := c.Movie(context.Background(), 5); !errors.Is(err, ErrUnavailable) {
		t.Errorf("a scan never gets a stale answer: %v", err)
	}
}
