package tmdb

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"time"

	"github.com/rabbitears-media/server/server/internal/respcache"
)

const (
	feedTTL     = 36 * time.Hour
	searchTTL   = time.Hour
	detailsTTL  = 24 * time.Hour
	staleMaxAge = 7 * 24 * time.Hour
	feedPages   = 2
	// upcomingDays is how far ahead the upcoming movies feed looks.
	upcomingDays = 180
	dateLayout   = time.DateOnly
)

// policy is how one call uses the response cache. A name replaces the
// hashed cache name, so a date in the query never changes the file.
type policy struct {
	ttl            time.Duration
	stale, refresh bool
	name           string
}

// getWith fetches path with query through the cache under p. With stale,
// an unavailable or rate-limiting TMDB is answered from an entry up to
// staleMaxAge old; refresh skips the cache read.
func (c *Client) getWith(ctx context.Context, path string, q url.Values, p policy, out any) error {
	key := c.apiKey()
	if key == "" {
		return ErrNoKey
	}
	name := cmp.Or(p.name, c.cacheName(path, q))
	if !p.refresh && respcache.Load(c.cacheDir, name, p.ttl, c.now(), out) {
		return nil
	}
	b, err := c.fetch(ctx, key, path, q)
	if err == nil {
		if err = json.Unmarshal(b, out); err != nil {
			err = fmt.Errorf("%w: bad response: %w", ErrUnavailable, err)
		}
	}
	if err != nil {
		if p.stale && (errors.Is(err, ErrUnavailable) || errors.Is(err, ErrRateLimited)) &&
			respcache.Load(c.cacheDir, name, staleMaxAge, c.now(), out) {
			return nil
		}
		return err
	}
	respcache.Store(c.cacheDir, name, b)
	return nil
}

// Title is a movie or show as TMDB lists it.
type Title struct {
	Kind                                                  string // "movie" or "show"
	ID                                                    int64
	Name, Overview, ReleaseDate, PosterPath, BackdropPath string
}

// SeasonRef is one season of a show.
type SeasonRef struct {
	Number   int
	Name     string
	Episodes int
	AirDate  string
}

// TitleDetails is a title with what its page shows.
type TitleDetails struct {
	Title
	Runtime int // minutes
	Genres  []string
	TVDBID  int64       // 0 when TMDB has none; always 0 for a movie
	Seasons []SeasonRef // a show's, season 0 left out
}

// Feeds are the fixed discovery feed ids.
var Feeds = []string{"trending", "popular_movies", "popular_shows", "upcoming_movies", "upcoming_shows"}

type rawTitle struct {
	rawResult
	MediaType    string `json:"media_type"`
	Overview     string `json:"overview"`
	PosterPath   string `json:"poster_path"`
	BackdropPath string `json:"backdrop_path"`
}

type titlePage struct {
	Results    []rawTitle `json:"results"`
	TotalPages int        `json:"total_pages"`
}

// titles maps a page's results, dropping people. kind is the kind of every
// result, or "" when each result names its own.
func (p titlePage) titles(kind string) []Title {
	var out []Title
	for _, r := range p.Results {
		k := kind
		if k == "" {
			k = r.MediaType
		}
		switch k {
		case "movie":
		case "tv", "show":
			k = "show"
		default:
			continue
		}
		res := r.result()
		out = append(out, Title{Kind: k, ID: r.ID, Name: res.Title, Overview: r.Overview, ReleaseDate: res.ReleaseDate,
			PosterPath: r.PosterPath, BackdropPath: r.BackdropPath})
	}
	return out
}

// feedCall is the TMDB call behind a feed: its path, the kind of its
// results ("" when mixed) and its query without the page.
func feedCall(feed string, today time.Time) (path, kind string, q url.Values, ok bool) {
	q = url.Values{"include_adult": {"false"}}
	popular := func() { q.Set("sort_by", "popularity.desc") }
	switch feed {
	case "trending":
		return "/trending/all/week", "", q, true
	case "popular_movies":
		popular()
		return "/discover/movie", "movie", q, true
	case "popular_shows":
		popular()
		return "/discover/tv", "show", q, true
	case "upcoming_movies":
		popular()
		q.Set("primary_release_date.gte", today.Format(dateLayout))
		q.Set("primary_release_date.lte", today.AddDate(0, 0, upcomingDays).Format(dateLayout))
		return "/discover/movie", "movie", q, true
	case "upcoming_shows":
		popular()
		q.Set("first_air_date.gte", today.Format(dateLayout))
		return "/discover/tv", "show", q, true
	}
	return "", "", nil, false
}

// Feed lists a feed's titles, two TMDB pages of them, people dropped. A
// failing TMDB is answered from an entry up to 7 days old; refresh skips
// the cache read.
func (c *Client) Feed(ctx context.Context, feed string, today time.Time, refresh bool) ([]Title, error) {
	path, kind, q, ok := feedCall(feed, today)
	if !ok {
		return nil, fmt.Errorf("tmdb: unknown feed %q", feed)
	}
	var out []Title
	for page := 1; page <= feedPages; page++ {
		q.Set("page", strconv.Itoa(page))
		var r titlePage
		p := policy{ttl: feedTTL, stale: true, refresh: refresh, name: fmt.Sprintf("feed-%s-%d.json", feed, page)}
		if err := c.getWith(ctx, path, q, p, &r); err != nil {
			return nil, err
		}
		out = append(out, r.titles(kind)...)
	}
	return out, nil
}

// SearchTitles searches movies and shows by title; pages is TMDB's count of
// result pages.
func (c *Client) SearchTitles(ctx context.Context, query string, page int) (titles []Title, pages int, err error) {
	q := url.Values{"query": {query}, "page": {strconv.Itoa(page)}, "include_adult": {"false"}}
	var r titlePage
	if err := c.getWith(ctx, "/search/multi", q, policy{ttl: searchTTL, stale: true}, &r); err != nil {
		return nil, 0, err
	}
	return r.titles(""), r.TotalPages, nil
}

type rawDetails struct {
	rawTitle
	Runtime  int     `json:"runtime"`
	RunTimes []int   `json:"episode_run_time"`
	Genres   []Genre `json:"genres"`
	Seasons  []struct {
		Number   int    `json:"season_number"`
		Name     string `json:"name"`
		Episodes int    `json:"episode_count"`
		AirDate  string `json:"air_date"`
	} `json:"seasons"`
	ExternalIDs struct {
		TVDB int64 `json:"tvdb_id"`
	} `json:"external_ids"`
}

func (c *Client) titleDetails(ctx context.Context, kind, path string, q url.Values) (*TitleDetails, error) {
	var r rawDetails
	if err := c.getWith(ctx, path, q, policy{ttl: detailsTTL, stale: true}, &r); err != nil {
		return nil, err
	}
	res := r.result()
	d := &TitleDetails{Title: Title{Kind: kind, ID: r.ID, Name: res.Title, Overview: r.Overview, ReleaseDate: res.ReleaseDate,
		PosterPath: r.PosterPath, BackdropPath: r.BackdropPath}, Runtime: r.Runtime, TVDBID: r.ExternalIDs.TVDB}
	if len(r.RunTimes) > 0 {
		d.Runtime = r.RunTimes[0]
	}
	for _, g := range r.Genres {
		d.Genres = append(d.Genres, g.Name)
	}
	for _, s := range r.Seasons {
		if s.Number >= 1 {
			d.Seasons = append(d.Seasons, SeasonRef{Number: s.Number, Name: s.Name, Episodes: s.Episodes, AirDate: s.AirDate})
		}
	}
	return d, nil
}

// MovieTitle returns what a movie's title page shows.
func (c *Client) MovieTitle(ctx context.Context, id int64) (*TitleDetails, error) {
	return c.titleDetails(ctx, "movie", "/movie/"+strconv.FormatInt(id, 10), nil)
}

// ShowTitle returns what a show's title page shows, with its TVDB id.
func (c *Client) ShowTitle(ctx context.Context, id int64) (*TitleDetails, error) {
	return c.titleDetails(ctx, "show", "/tv/"+strconv.FormatInt(id, 10), url.Values{"append_to_response": {"external_ids"}})
}
