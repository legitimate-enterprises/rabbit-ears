package service

import (
	"slices"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/collection"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playlist"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/progress"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/youtube"
)

// UpNextService answers what plays when a movie, episode or video ends.
type UpNextService struct {
	items       *item.Repo
	collections *collection.Repo
	youtube     *youtube.Repo
	playlists   *playlist.Repo
	files       *mediafile.Repo
	progress    *ProgressService
}

// NewUpNextService returns an UpNextService over its repositories.
func NewUpNextService(items *item.Repo, collections *collection.Repo, yt *youtube.Repo, playlists *playlist.Repo,
	files *mediafile.Repo, progress *ProgressService) *UpNextService {
	return &UpNextService{items, collections, yt, playlists, files, progress}
}

// NextPlay is what plays next: the item and, for a playlist's row, the
// row's index and edition.
type NextPlay struct {
	Item      *item.Item
	Index     *int
	EditionID *uid.ID
}

// After answers what plays when it ends for who: from a container where it
// is the anchor of who's progress, the progress's next row; else the
// playlist's next row (after index) when it was played from p, a playlist
// who may read; else the next episode, film or video. It answers nil for
// nothing, and db.ErrNotFound when it is not a movie of collectionID.
func (s *UpNextService) After(who *account.Account, it *item.Item, p *playlist.Playlist, collectionID *uid.ID, index *int) (*NextPlay, error) {
	a, browsing := AudienceFor(who), BrowseAudienceFor(who)
	var out NextPlay
	// fromProgress answers the row after the anchor of the profile's
	// progress in the container, when the item is that anchor.
	fromProgress := func(kind string, id uid.ID) (bool, error) {
		row, at, ok, anchored, err := s.progress.Next(kind, who.ID, id, it.ID, browsing)
		if err != nil || !anchored || !ok {
			return anchored, err
		}
		if out.Item, err = s.items.Get(row.ItemID); err != nil {
			return true, err
		}
		if kind == progress.Playlist {
			out.Index, out.EditionID = &at, row.EditionID
		}
		return true, nil
	}
	switch {
	case p != nil:
		if KeepsProgress(p) {
			if anchored, err := fromProgress(progress.Playlist, p.ID); err != nil || anchored && out.Item == nil {
				return nil, err
			}
		}
		if out.Item == nil {
			row, at, ok, err := s.NextRow(p.ID, it.ID, index, a)
			if err != nil || !ok {
				return nil, err
			}
			if out.Item, err = s.items.Get(row.ItemID); err != nil {
				return nil, err
			}
			out.Index = &at
			out.EditionID = row.EditionID
		}
	case collectionID != nil:
		movies, err := s.collections.Movies(*collectionID, browsing, -1, 0)
		if err != nil {
			return nil, err
		}
		if !slices.Contains(movies, it.ID) {
			return nil, db.ErrNotFound
		}
		if anchored, err := fromProgress(progress.Collection, *collectionID); err != nil || anchored && out.Item == nil {
			return nil, err
		}
	}
	if out.Item == nil {
		next, err := s.Next(it, a)
		if err != nil || next == nil {
			return nil, err
		}
		out.Item = next
	}
	return &out, nil
}

// Next is what follows it for the audience, nil for nothing.
func (s *UpNextService) Next(it *item.Item, a item.Audience) (*item.Item, error) {
	var id *uid.ID
	var err error
	switch it.Kind {
	case item.Episode:
		id, err = s.items.NextEpisode(it.ID, a)
	case item.Movie:
		id, err = s.collections.NextMovie(it.ID, a)
	case item.Video:
		id, err = s.youtube.NextVideo(it.ID, a)
	}
	if err != nil || id == nil {
		return nil, err
	}
	return s.items.Get(*id)
}

// NextRow is the row after index of the playlist's play order for the
// audience, else after itemID's first row, skipping rows with no file on
// disk; it answers the row's index too, and ok false for none.
func (s *UpNextService) NextRow(playlistID, itemID uid.ID, index *int, a item.Audience) (row playlist.Row, at int, ok bool, err error) {
	rows, err := s.playlists.PlayOrder(playlistID, a, -1, 0)
	if err != nil {
		return row, 0, false, err
	}
	at = -1
	if index != nil && *index < len(rows) && rows[*index].ItemID == itemID {
		at = *index
	}
	for i := 0; at < 0 && i < len(rows); i++ {
		if rows[i].ItemID == itemID {
			at = i
		}
	}
	if at < 0 {
		return row, 0, false, nil
	}
	// Chunks keep each lookup under SQLite's bound-variable limit.
	const chunk = 500
	for from := at + 1; from < len(rows); from += chunk {
		tail := rows[from:min(from+chunk, len(rows))]
		ids := make([]uid.ID, len(tail))
		for i, r := range tail {
			ids[i] = r.ItemID
		}
		gone, err := s.files.Unavailable(ids)
		if err != nil {
			return row, 0, false, err
		}
		for i, r := range tail {
			if !gone[r.ItemID] {
				return r, from + i, true, nil
			}
		}
	}
	return row, 0, false, nil
}
