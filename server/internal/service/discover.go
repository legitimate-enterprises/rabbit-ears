package service

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/rabbitears-media/server/server/internal/item"
	"github.com/rabbitears-media/server/server/internal/logstore"
	"github.com/rabbitears-media/server/server/internal/respcache"
	"github.com/rabbitears-media/server/server/internal/tmdb"
	"github.com/rabbitears-media/server/server/internal/uid"
)

const (
	// responseMaxAge is how long a cached TMDB response is kept; its folder has no size cap.
	responseMaxAge = 7 * 24 * time.Hour
	// imageMaxAge and imageMaxBytes bound the discovery image folder.
	imageMaxAge   = 30 * 24 * time.Hour
	imageMaxBytes = 2 << 30
)

// DiscoverSource is TMDB's discovery calls.
type DiscoverSource interface {
	TitleSource
	Feed(ctx context.Context, feed string, today time.Time, refresh bool) ([]tmdb.Title, error)
	SearchTitles(ctx context.Context, query string, page int) (titles []tmdb.Title, pages int, err error)
}

// DiscoverTitle is a TMDB title with what the library and the requests say of it.
type DiscoverTitle struct {
	tmdb.Title
	Status TitleStatus
}

// DiscoverRow is one feed's titles.
type DiscoverRow struct {
	ID     string
	Titles []DiscoverTitle
}

// DiscoverSeason is a season of a show with whether the library has it and
// whether a request holds it.
type DiscoverSeason struct {
	tmdb.SeasonRef
	Available, Requested bool
}

// DiscoverDetails is a title page.
type DiscoverDetails struct {
	tmdb.TitleDetails
	Status  TitleStatus
	Seasons []DiscoverSeason
}

// DiscoverService reads TMDB's feeds, search and title details for the
// requests feature and joins each answer with the library and the requests.
type DiscoverService struct {
	requests *RequestService
	settings RequestSettings
	// Source is TMDB; set before the first call.
	Source DiscoverSource
	// Images downloads into ImageDir what Refresh keeps of each title;
	// ResponseDir is the folder of cached TMDB responses.
	Images      ImageCache
	ImageDir    string
	ResponseDir string
	// Now stamps the day; nil is the clock.
	Now func() time.Time
}

// NewDiscoverService returns a DiscoverService over requests.
func NewDiscoverService(requests *RequestService, settings RequestSettings) *DiscoverService {
	return &DiscoverService{requests: requests, settings: settings}
}

func (s *DiscoverService) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

// join attaches each title's status for the profile who.
func (s *DiscoverService) join(who uid.ID, titles ...[]tmdb.Title) ([][]DiscoverTitle, error) {
	var refs []TitleRef
	for _, ts := range titles {
		for _, t := range ts {
			refs = append(refs, TitleRef{t.Kind, t.ID})
		}
	}
	statuses, err := s.requests.Statuses(who, refs)
	if err != nil {
		return nil, err
	}
	out := make([][]DiscoverTitle, len(titles))
	for i, ts := range titles {
		out[i] = make([]DiscoverTitle, 0, len(ts))
		for _, t := range ts {
			out[i] = append(out[i], DiscoverTitle{Title: t, Status: statuses[TitleRef{t.Kind, t.ID}]})
		}
	}
	return out, nil
}

// Rows answers the feeds, each as its last good answer from TMDB. A feed
// that fails with nothing stale is left out; when every feed fails, so is
// the answer.
func (s *DiscoverService) Rows(ctx context.Context, who uid.ID) ([]DiscoverRow, error) {
	if !s.settings.RequestsOn() {
		return nil, ErrRequestsOff
	}
	var ids []string
	var feeds [][]tmdb.Title
	var failed error
	for _, id := range tmdb.Feeds {
		ts, err := s.Source.Feed(ctx, id, s.now(), false)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			failed = errors.Join(failed, err)
			continue
		}
		ids, feeds = append(ids, id), append(feeds, ts)
	}
	if len(feeds) == 0 && failed != nil {
		return nil, failed
	}
	joined, err := s.join(who, feeds...)
	if err != nil {
		return nil, err
	}
	rows := make([]DiscoverRow, len(ids))
	for i, id := range ids {
		rows[i] = DiscoverRow{ID: id, Titles: joined[i]}
	}
	return rows, nil
}

// Search finds titles by name; pages is TMDB's count of result pages.
func (s *DiscoverService) Search(ctx context.Context, who uid.ID, q string, page int) (titles []DiscoverTitle, pages int, err error) {
	if !s.settings.RequestsOn() {
		return nil, 0, ErrRequestsOff
	}
	found, pages, err := s.Source.SearchTitles(ctx, q, page)
	if err != nil {
		return nil, 0, err
	}
	joined, err := s.join(who, found)
	if err != nil {
		return nil, 0, err
	}
	return joined[0], pages, nil
}

// Details is a title's page: kind is "movie" or "show". An id TMDB does not
// know is tmdb.ErrNotFound.
func (s *DiscoverService) Details(ctx context.Context, who uid.ID, kind string, tmdbID int64) (*DiscoverDetails, error) {
	if !s.settings.RequestsOn() {
		return nil, ErrRequestsOff
	}
	var det *tmdb.TitleDetails
	var err error
	if kind == "movie" {
		det, err = s.Source.MovieTitle(ctx, tmdbID)
	} else {
		det, err = s.Source.ShowTitle(ctx, tmdbID)
	}
	if err != nil {
		return nil, err
	}
	ref := TitleRef{kind, tmdbID}
	statuses, err := s.requests.Statuses(who, []TitleRef{ref})
	if err != nil {
		return nil, err
	}
	out := &DiscoverDetails{TitleDetails: *det, Status: statuses[ref]}
	if kind != "show" {
		return out, nil
	}
	have, err := s.requests.SeasonsAvailable(tmdbID)
	if err != nil {
		return nil, err
	}
	asked := map[int]bool{}
	if q := out.Status.Request; q != nil {
		for _, v := range q.Seasons {
			asked[v.Number] = true
		}
	}
	out.Seasons = make([]DiscoverSeason, 0, len(det.Seasons))
	for _, v := range det.Seasons {
		out.Seasons = append(out.Seasons, DiscoverSeason{SeasonRef: v, Available: have[v.Number], Requested: asked[v.Number]})
	}
	return out, nil
}

// Refresh is the daily discovery task: while requests are on it asks TMDB
// for every feed afresh and stores each title's poster and backdrop, and it
// always prunes the response cache and the image folder. It returns a
// summary, and with it the error of a feed TMDB would not answer.
func (s *DiscoverService) Refresh(ctx context.Context) (string, error) {
	var feeds, images, failedImages int
	var failed error
	on := s.settings.RequestsOn()
	if on {
		feeds, images, failedImages, failed = s.refreshFeeds(ctx)
	}
	removed, err := s.prune()
	switch {
	case !on:
		return fmt.Sprintf("Requests are off; %d cached files removed", removed), err
	case ctx.Err() != nil:
		return "", ctx.Err()
	}
	sum := fmt.Sprintf("%d feeds refreshed, %d images stored, %d cached files removed", feeds, images, removed)
	if failedImages > 0 {
		sum += fmt.Sprintf(", %d images failed", failedImages)
	}
	return sum, errors.Join(failed, err)
}

// refreshFeeds refreshes the feeds and stores each distinct title image once.
func (s *DiscoverService) refreshFeeds(ctx context.Context) (feeds, stored, failedImages int, failed error) {
	type image struct{ size, path string }
	seen := map[image]bool{}
	for _, id := range tmdb.Feeds {
		if ctx.Err() != nil {
			return
		}
		ts, err := s.Source.Feed(ctx, id, s.now(), true)
		if err != nil {
			failed = errors.Join(failed, fmt.Errorf("feed %s: %w", id, err))
			continue
		}
		feeds++
		for _, t := range ts {
			for _, im := range []image{{item.PosterSize, t.PosterPath}, {item.BackdropSize, t.BackdropPath}} {
				if im.path == "" || seen[im] || s.Images == nil {
					continue
				}
				seen[im] = true
				if _, err := s.Images.CacheImage(ctx, s.ImageDir, im.size, im.path); err != nil {
					failedImages++
					logstore.Log("tmdb").Debug("Could not store a discovery image", "path", im.path, "err", err)
					continue
				}
				stored++
			}
		}
	}
	return
}

func (s *DiscoverService) prune() (int, error) {
	now := s.now()
	responses, err := respcache.Prune(s.ResponseDir, responseMaxAge, 0, now)
	images, ierr := respcache.Prune(s.ImageDir, imageMaxAge, imageMaxBytes, now)
	return responses + images, errors.Join(err, ierr)
}
