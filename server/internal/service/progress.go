package service

import (
	"cmp"
	"errors"
	"slices"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/collection"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/live"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playlist"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/progress"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/watchstate"
)

var (
	// ErrNotInOrder means the item is not in the container's play order
	// for the profile.
	ErrNotInOrder = errors.New("the item is not in the play order")
	// ErrNoProgress means the playlist keeps no progress: music, or a
	// station's own.
	ErrNoProgress = errors.New("a music or station playlist keeps no progress")
)

// Statuses of container progress.
const (
	ProgressResuming = "resuming"
	ProgressNext     = "next"
	ProgressComplete = "complete"
)

// KeepsProgress reports whether a playlist keeps progress: neither music
// nor a station's own.
func KeepsProgress(p *playlist.Playlist) bool { return p.Kind != playlist.Music && !p.StationOwned }

// ProgressService keeps profiles' progress through playlists and TMDB
// collections, each read through the play order its audience sees.
type ProgressService struct {
	repos       map[string]*progress.Repo
	playlists   *PlaylistService
	collections *collection.Repo
	files       *mediafile.Repo
	watch       *watchstate.Repo
	// Events hears of each move of a profile's progress.
	Events *live.Hub
}

// NewProgressService returns a ProgressService over d.
func NewProgressService(d db.DBTX, playlists *PlaylistService) *ProgressService {
	return &ProgressService{map[string]*progress.Repo{progress.Playlist: progress.Playlists(d), progress.Collection: progress.Collections(d)},
		playlists, collection.New(d), mediafile.New(d), watchstate.New(d), nil}
}

// ProgressView is progress as read now: Row is the current row, at Index
// of the Count rows, nil when the run is Complete; ActivityAt is the later
// of its change and the anchor item's last play. A listed one carries its
// Playlist or Collection.
type ProgressView struct {
	*progress.Progress
	Kind       string
	Status     string
	Index      int
	Count      int
	Row        *progress.Row
	ActivityAt time.Time
	Playlist   *playlist.Playlist
	Collection *collection.View
}

// ProgressMove is a move of a profile's progress to the row at Index, or
// else the first row, of ItemID: Skip moves to the row after it instead,
// and Restart begins a new run.
type ProgressMove struct {
	Index   int
	ItemID  uid.ID
	Restart bool
	Skip    bool
}

// order is the container's play order for the audience.
func (s *ProgressService) order(kind string, id uid.ID, a item.Audience) ([]progress.Row, error) {
	if kind == progress.Collection {
		ids, err := s.collections.Movies(id, a, -1, 0)
		out := make([]progress.Row, len(ids))
		for i, m := range ids {
			out[i].ItemID = m
		}
		return out, err
	}
	rows, err := s.playlists.Repo().PlayOrder(id, a, -1, 0)
	out := make([]progress.Row, len(rows))
	for i, r := range rows {
		out[i] = progress.Row{EntryID: r.EntryID, ItemID: r.ItemID, EditionID: r.EditionID}
	}
	return out, err
}

func (s *ProgressService) current(kind string, p *progress.Progress, rows []progress.Row, past bool) (int, error) {
	finished, err := s.repos[kind].Finished(p.AccountID, p.ContainerID)
	if err != nil {
		return 0, err
	}
	return progress.Current(p, rows, finished, past, s.files.Unavailable)
}

func (s *ProgressService) view(kind string, p *progress.Progress, rows []progress.Row) (*ProgressView, error) {
	i, err := s.current(kind, p, rows, false)
	if err != nil {
		return nil, err
	}
	v := &ProgressView{Progress: p, Kind: kind, Status: ProgressComplete, Index: i, Count: len(rows), ActivityAt: p.ChangedAt}
	if i < len(rows) {
		v.Row, v.Status = &rows[i], ProgressNext
		w, err := s.watch.Get(p.AccountID, rows[i].ItemID)
		if err != nil && !errors.Is(err, db.ErrNotFound) {
			return nil, err
		}
		if w != nil && w.PositionMs > 0 {
			v.Status = ProgressResuming
		}
	}
	if p.ItemID != nil {
		w, err := s.watch.Get(p.AccountID, *p.ItemID)
		if err != nil && !errors.Is(err, db.ErrNotFound) {
			return nil, err
		}
		if w != nil && w.LastPlayedAt != nil && w.LastPlayedAt.After(v.ActivityAt) {
			v.ActivityAt = *w.LastPlayedAt
		}
	}
	return v, nil
}

// Read is the profile's progress in the container as the audience sees
// it, else db.ErrNotFound.
func (s *ProgressService) Read(kind string, accountID, id uid.ID, a item.Audience) (*ProgressView, error) {
	p, err := s.repos[kind].Get(accountID, id)
	if err != nil {
		return nil, err
	}
	rows, err := s.order(kind, id, a)
	if err != nil {
		return nil, err
	}
	return s.view(kind, p, rows)
}

// List is the profile's progress of one kind in the containers it may
// still play, latest activity first.
func (s *ProgressService) List(kind string, accountID uid.ID, a item.Audience) ([]*ProgressView, error) {
	all, err := s.repos[kind].List(accountID)
	if err != nil {
		return nil, err
	}
	out := []*ProgressView{}
	for _, p := range all {
		var pl *playlist.Playlist
		var c *collection.View
		if kind == progress.Collection {
			c, err = s.collections.Seen(p.ContainerID, a)
		} else if pl, err = s.playlists.Repo().Get(p.ContainerID); err == nil {
			if _, err = s.playlists.Access(pl, accountID); err == nil && !KeepsProgress(pl) {
				err = ErrNoProgress
			}
		}
		if errors.Is(err, db.ErrNotFound) || errors.Is(err, ErrNotShared) || errors.Is(err, ErrNoProgress) {
			continue
		}
		if err != nil {
			return nil, err
		}
		rows, err := s.order(kind, p.ContainerID, a)
		if err != nil {
			return nil, err
		}
		v, err := s.view(kind, p, rows)
		if err != nil {
			return nil, err
		}
		v.Playlist, v.Collection = pl, c
		out = append(out, v)
	}
	slices.SortStableFunc(out, byActivity)
	return out, nil
}

// Move moves the profile's progress in the container as of instant at,
// unless it changed later, and reports whether it did; either way it
// answers the progress stored. A move continues the run unless it
// restarts, there is none, or the stored one is complete.
func (s *ProgressService) Move(kind string, accountID, id uid.ID, m ProgressMove, at time.Time, a item.Audience) (*ProgressView, bool, error) {
	rows, err := s.order(kind, id, a)
	if err != nil {
		return nil, false, err
	}
	i := -1
	if m.Index < len(rows) && rows[m.Index].ItemID == m.ItemID {
		i = m.Index
	}
	for j := 0; i < 0 && j < len(rows); j++ {
		if rows[j].ItemID == m.ItemID {
			i = j
		}
	}
	if i < 0 {
		return nil, false, ErrNotInOrder
	}
	if m.Skip {
		i++
	}
	p := &progress.Progress{AccountID: accountID, ContainerID: id, Seq: i, StartedAt: at}
	if i < len(rows) {
		p.EntryID, p.ItemID = rows[i].EntryID, &rows[i].ItemID
	}
	repo := s.repos[kind]
	old, err := repo.Get(accountID, id)
	switch {
	case errors.Is(err, db.ErrNotFound):
	case err != nil:
		return nil, false, err
	case !m.Restart:
		cur, err := s.current(kind, old, rows, false)
		if err != nil {
			return nil, false, err
		}
		if cur < len(rows) {
			p.StartedAt = old.StartedAt
		}
	}
	saved, err := repo.SaveAt(p, at)
	if err == nil && !saved {
		p, err = repo.Get(accountID, id)
	}
	if err != nil {
		return nil, false, err
	}
	v, err := s.view(kind, p, rows)
	return v, saved, err
}

// MoveTold is Move, telling the profile's clients when it moved.
func (s *ProgressService) MoveTold(kind string, accountID, id uid.ID, m ProgressMove, at time.Time, a item.Audience) (*ProgressView, error) {
	v, saved, err := s.Move(kind, accountID, id, m, at, a)
	if err == nil && saved {
		s.Changed(kind, accountID, id)
	}
	return v, err
}

// Changed tells the account's clients that its progress through the
// container changed.
func (s *ProgressService) Changed(kind string, accountID, id uid.ID) {
	e := live.Event{Kind: live.Progress, AccountIDs: []uid.ID{accountID}}
	if kind == progress.Collection {
		e.CollectionID = &id
	} else {
		e.PlaylistID = &id
	}
	s.Events.Publish(e)
}

// Delete forgets the profile's progress in the container as of instant at,
// unless it changed later; one never saved is db.ErrNotFound.
func (s *ProgressService) Delete(kind string, accountID, id uid.ID, at time.Time) error {
	return s.repos[kind].DeleteAt(accountID, id, at)
}

// Next is what follows itemID in the container when it is the anchor of
// the profile's progress there: the first row after it not finished in the
// run and with a file on disk, ok false for none. anchored is false when
// itemID is not the anchor.
func (s *ProgressService) Next(kind string, accountID, id, itemID uid.ID, a item.Audience) (row progress.Row, at int, ok, anchored bool, err error) {
	p, err := s.repos[kind].Get(accountID, id)
	if errors.Is(err, db.ErrNotFound) || err == nil && (p.ItemID == nil || *p.ItemID != itemID) {
		return row, 0, false, false, nil
	}
	if err != nil {
		return row, 0, false, false, err
	}
	rows, err := s.order(kind, id, a)
	if err != nil {
		return row, 0, false, true, err
	}
	i, err := s.current(kind, p, rows, true)
	if err != nil || i == len(rows) {
		return row, 0, false, true, err
	}
	return rows[i], i, true, true, nil
}

// byActivity orders progress views latest activity first, then by kind and
// container id, so equal times keep a stable order.
func byActivity(x, y *ProgressView) int {
	return cmp.Or(y.ActivityAt.Compare(x.ActivityAt), cmp.Compare(x.Kind, y.Kind), slices.Compare(x.ContainerID[:], y.ContainerID[:]))
}
