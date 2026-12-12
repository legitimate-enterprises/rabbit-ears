package service

import (
	"cmp"
	"errors"
	"math"
	"slices"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/homerow"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/station"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/watchstate"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/youtube"
)

// Home's rows, in the order Home shows them by default.
const (
	HomeContinueWatching = "continue_watching"
	HomeNextUp           = "next_up"
	HomeOnNow            = "on_now"
	HomeOccasion         = "occasion"
	HomeRecentlyAdded    = "recently_added"
	HomeNewVideos        = "new_videos"
)

// How many entries a Home row holds at most.
const (
	homeResuming = 20
	homeNextUp   = 12
	homeShelf    = 20
)

// HomeService assembles the rows of a profile's Home.
type HomeService struct {
	items     *item.Repo
	watch     *watchstate.Repo
	youtube   *youtube.Repo
	files     *mediafile.Repo
	rows      *homerow.Repo
	occasions *OccasionService
	stations  *StationService
}

// NewHomeService returns a HomeService over its repositories and services.
func NewHomeService(items *item.Repo, watch *watchstate.Repo, yt *youtube.Repo, files *mediafile.Repo, rows *homerow.Repo,
	occasions *OccasionService, stations *StationService) *HomeService {
	return &HomeService{items, watch, yt, files, rows, occasions, stations}
}

// HomeRow is one row of Home: Kind is one of the Home constants, and
// Occasion is an occasion row's.
type HomeRow struct {
	Kind     string
	Occasion *ActiveOccasion
	Entries  []HomeEntry
}

// HomeEntry is one tile, exactly one of Item, Video and Station.
type HomeEntry struct {
	// Item is a movie, show or episode; Show an episode's show, State the
	// profile's state of Item (nil for none) and Progress a show's.
	Item     *item.Item
	Show     *item.Item
	State    *watchstate.State
	Progress *watchstate.ShowProgress
	Video    *youtube.VideoView
	Station  *station.Station
	Airing   Airing
}

// Home is the viewer's Home on the calendar day, given at midnight UTC,
// as the viewer's audience sees it: Continue watching, then the rows the
// profile shows in its order. A row with no entries is left out, and so is
// a kind only does not name; a nil only names every kind.
func (s *HomeService) Home(v station.Viewer, day time.Time, only []string) ([]HomeRow, error) {
	wanted := func(kind string) bool { return only == nil || slices.Contains(only, kind) }
	progress, err := s.watch.ShowProgress(v.ProfileID, v.Audience, -1, 0)
	if err != nil {
		return nil, err
	}
	byShow := map[uid.ID]*watchstate.ShowProgress{}
	for _, p := range progress {
		byShow[p.ShowID] = p
	}
	rows := []HomeRow{}
	add := func(kind string, o *ActiveOccasion, es []HomeEntry, err error) error {
		if err == nil && len(es) > 0 {
			rows = append(rows, HomeRow{kind, o, es})
		}
		return err
	}
	if wanted(HomeContinueWatching) {
		es, err := s.resuming(v)
		if err = add(HomeContinueWatching, nil, es, err); err != nil {
			return nil, err
		}
	}
	order, err := s.rows.List(v.ProfileID)
	if err != nil {
		return nil, err
	}
	for _, r := range order {
		if !r.Enabled || !wanted(r.Kind) {
			continue
		}
		var es []HomeEntry
		switch r.Kind {
		case HomeNextUp:
			es, err = s.nextUp(v, progress)
			err = add(r.Kind, nil, es, err)
		case HomeOnNow:
			es, err = s.onNow(v)
			err = add(r.Kind, nil, es, err)
		case HomeOccasion:
			var active []ActiveOccasion
			active, err = s.occasions.Active(day, v.ProfileID, v.Audience, nil)
			for i := 0; err == nil && i < len(active); i++ {
				var ms []*item.Item
				ms, err = s.items.List(item.Filter{OccasionID: &active[i].ID, Catalog: true, Daily: time.Now().UTC(), Audience: v.Audience, Limit: homeShelf})
				if err == nil {
					es, err = s.entries(v, ms, byShow)
				}
				err = add(r.Kind, &active[i], es, err)
			}
		case HomeRecentlyAdded:
			es, err = s.recent(v, byShow)
			err = add(r.Kind, nil, es, err)
		case HomeNewVideos:
			es, err = s.newVideos(v)
			err = add(r.Kind, nil, es, err)
		}
		if err != nil {
			return nil, err
		}
	}
	return rows, nil
}

// newVideos is the profile's unwatched YouTube videos, newest first.
func (s *HomeService) newVideos(v station.Viewer) ([]HomeEntry, error) {
	vs, err := s.youtube.Videos(youtube.VideoFilter{Unwatched: true, AccountID: &v.ProfileID, Audience: v.Audience, Limit: homeShelf})
	var es []HomeEntry
	for _, vv := range vs {
		es = append(es, HomeEntry{Video: vv})
	}
	return es, err
}

// resuming is Continue watching: movies, episodes and videos in progress,
// latest played first, titles before videos on a tie.
func (s *HomeService) resuming(v station.Viewer) ([]HomeEntry, error) {
	states, err := s.watch.InProgress(v.ProfileID, v.Audience, homeResuming)
	if err != nil {
		return nil, err
	}
	videos, err := s.youtube.Videos(youtube.VideoFilter{InProgress: true, Sort: "played", AccountID: &v.ProfileID, Audience: v.Audience, Limit: homeResuming})
	if err != nil {
		return nil, err
	}
	out := []HomeEntry{}
	for _, w := range states {
		en, ok, err := s.resumingEntry(v, w)
		if err != nil {
			return nil, err
		}
		if ok {
			out = append(out, en)
		}
	}
	for _, vv := range videos {
		out = append(out, HomeEntry{Video: vv})
	}
	played := func(e HomeEntry) int64 {
		var at *time.Time
		if e.Video != nil {
			at = e.Video.LastPlayedAt
		} else {
			at = e.State.LastPlayedAt
		}
		if at == nil {
			return 0
		}
		return at.UnixMilli()
	}
	slices.SortStableFunc(out, func(a, b HomeEntry) int { return cmp.Compare(played(b), played(a)) })
	return out[:min(len(out), homeResuming)], nil
}

// resumingEntry is w's entry, with w as its state: reading the state again
// could find it deleted meanwhile. Not ok when the item is gone.
func (s *HomeService) resumingEntry(v station.Viewer, w *watchstate.State) (HomeEntry, bool, error) {
	it, err := s.items.Get(w.ItemID)
	if errors.Is(err, db.ErrNotFound) {
		return HomeEntry{}, false, nil
	}
	if err != nil {
		return HomeEntry{}, false, err
	}
	en, err := s.entry(v, it, nil)
	if err != nil {
		return HomeEntry{}, false, err
	}
	en.State = w
	return en, true, nil
}

// nextUp is each played show at the episode ShowProgress names next, latest
// played first: one with every file missing gives way to the first
// unwatched one after it with a file on disk, and a show at an episode in
// progress is left out. A show with nothing watched is not played: episodes
// set back to unwatched keep when they last played.
func (s *HomeService) nextUp(v station.Viewer, progress []*watchstate.ShowProgress) ([]HomeEntry, error) {
	var played []*watchstate.ShowProgress
	var ids []uid.ID
	for _, p := range progress {
		if p.LastPlayedAt != nil && p.NextEpisodeID != nil && p.Unwatched < p.Episodes {
			played = append(played, p)
			ids = append(ids, *p.NextEpisodeID)
		}
	}
	// progress is by sort title, which a stable sort keeps among ties.
	slices.SortStableFunc(played, func(a, b *watchstate.ShowProgress) int { return b.LastPlayedAt.Compare(*a.LastPlayedAt) })
	gone, err := s.files.Unavailable(ids)
	if err != nil {
		return nil, err
	}
	out := []HomeEntry{}
	for _, p := range played {
		if len(out) == homeNextUp {
			break
		}
		id := p.NextEpisodeID
		var w *watchstate.State
		for gone[*id] || w != nil && w.Watched {
			// NextEpisode skips what has no file on disk.
			if id, err = s.items.NextEpisode(*id, v.Audience); err != nil || id == nil {
				break
			}
			gone[*id] = false
			if w, err = s.state(v.ProfileID, *id); err != nil {
				return nil, err
			}
		}
		if err != nil {
			return nil, err
		}
		if id == nil {
			continue
		}
		ep, err := s.items.Get(*id)
		if err != nil {
			return nil, err
		}
		en, err := s.entry(v, ep, nil)
		if err != nil {
			return nil, err
		}
		if en.State == nil || en.State.PositionMs == 0 {
			out = append(out, en)
		}
	}
	return out, nil
}

// onNow is the stations the viewer sees with something on air, by name.
func (s *HomeService) onNow(v station.Viewer) ([]HomeEntry, error) {
	// List slices a kid's stations by limit, so no bound is the largest one.
	all, _, err := s.stations.List(v, "", math.MaxInt32, 0)
	if err != nil {
		return nil, err
	}
	out := []HomeEntry{}
	for _, st := range all {
		if len(out) == homeShelf {
			break
		}
		a, err := s.stations.OnAir(st, v.Audience)
		if err != nil {
			return nil, err
		}
		if a.Status == OnAir {
			out = append(out, HomeEntry{Station: st, Airing: a})
		}
	}
	return out, nil
}

// recent is Recently added: movies and shows, newest added first.
func (s *HomeService) recent(v station.Viewer, byShow map[uid.ID]*watchstate.ShowProgress) ([]HomeEntry, error) {
	var all []*item.Item
	for _, kind := range []string{item.Movie, item.Show} {
		some, err := s.items.List(item.Filter{Kind: kind, Catalog: true, Newest: true, Audience: v.Audience, Limit: homeShelf})
		if err != nil {
			return nil, err
		}
		all = append(all, some...)
	}
	// As item.Filter.Newest orders one kind.
	slices.SortFunc(all, func(a, b *item.Item) int {
		return cmp.Or(b.AddedAt.Compare(a.AddedAt), slices.Compare(b.ID[:], a.ID[:]))
	})
	return s.entries(v, all[:min(len(all), homeShelf)], byShow)
}

func (s *HomeService) entries(v station.Viewer, items []*item.Item, byShow map[uid.ID]*watchstate.ShowProgress) ([]HomeEntry, error) {
	out := []HomeEntry{}
	for _, it := range items {
		en, err := s.entry(v, it, byShow)
		if err != nil {
			return nil, err
		}
		out = append(out, en)
	}
	return out, nil
}

// entry is it's tile, with an episode's show and the viewer's state.
func (s *HomeService) entry(v station.Viewer, it *item.Item, byShow map[uid.ID]*watchstate.ShowProgress) (HomeEntry, error) {
	en := HomeEntry{Item: it, Progress: byShow[it.ID]}
	var err error
	if it.Kind == item.Episode {
		var season *item.Item
		if season, err = s.items.Get(*it.ParentID); err == nil {
			en.Show, err = s.items.Get(*season.ParentID)
		}
	}
	if err == nil {
		en.State, err = s.state(v.ProfileID, it.ID)
	}
	return en, err
}

// state is the account's state of the item, nil for none.
func (s *HomeService) state(accountID, itemID uid.ID) (*watchstate.State, error) {
	w, err := s.watch.Get(accountID, itemID)
	if errors.Is(err, db.ErrNotFound) {
		return nil, nil
	}
	return w, err
}
