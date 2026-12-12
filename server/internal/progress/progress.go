// Package progress holds a profile's place in a playlist or TMDB collection
// and the rule that derives what plays next from it.
package progress

import (
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// Kinds of container.
const (
	Playlist   = "playlist"
	Collection = "collection"
)

// Progress is a profile's anchor in one container: the row it last started
// from or moved to, by EntryID (a playlist's only) and ItemID, either nil
// once gone, and that row's index Seq. StartedAt begins the current run.
type Progress struct {
	AccountID   uid.ID
	ContainerID uid.ID
	EntryID     *uid.ID
	ItemID      *uid.ID
	Seq         int
	StartedAt   time.Time
	// ChangedAt is the instant of the last move, the client's for one a
	// client made: the later instant wins.
	ChangedAt time.Time
}

// Repo persists one kind of container's progress.
type Repo struct {
	d          db.DBTX
	table, col string
	// entry is the entry column, NULL for a collection.
	entry string
}

// Playlists returns the repository of playlist progress over d.
func Playlists(d db.DBTX) *Repo {
	return &Repo{d, "playlist_progress", "playlist_id", "entry_id"}
}

// Collections returns the repository of collection progress over d.
func Collections(d db.DBTX) *Repo {
	return &Repo{d, "collection_progress", "collection_id", "NULL"}
}

func (r *Repo) cols() string {
	return `account_id, ` + r.col + `, ` + r.entry + `, item_id, seq, started_at, changed_at`
}

func scan(s db.Scanner) (*Progress, error) {
	var v Progress
	var started, changed int64
	if err := s.Scan(&v.AccountID, &v.ContainerID, &v.EntryID, &v.ItemID, &v.Seq, &started, &changed); err != nil {
		return nil, db.Wrap(err)
	}
	v.StartedAt, v.ChangedAt = db.FromMs(started), db.FromMs(changed)
	return &v, nil
}

// Get returns the profile's progress in the container or db.ErrNotFound.
func (r *Repo) Get(accountID, containerID uid.ID) (*Progress, error) {
	return scan(r.d.QueryRow(`SELECT `+r.cols()+` FROM `+r.table+` WHERE account_id = ? AND `+r.col+` = ?`, accountID, containerID))
}

// List is every progress of the profile, latest changed first.
func (r *Repo) List(accountID uid.ID) ([]*Progress, error) {
	rows, err := r.d.Query(`SELECT `+r.cols()+` FROM `+r.table+` WHERE account_id = ? ORDER BY changed_at DESC, `+r.col, accountID)
	return db.Collect(rows, err, scan)
}

// SaveAt saves v as changed at instant at, unless the stored progress
// changed later, and reports whether it saved.
func (r *Repo) SaveAt(v *Progress, at time.Time) (bool, error) {
	cols, vals := `account_id, `+r.col+`, item_id, seq, started_at, changed_at`, `?1, ?2, ?3, ?4, ?5, ?6`
	set := `item_id = excluded.item_id, seq = excluded.seq, started_at = excluded.started_at, changed_at = excluded.changed_at`
	args := []any{v.AccountID, v.ContainerID, v.ItemID, v.Seq, db.Ms(v.StartedAt), db.Ms(at)}
	if r.entry != "NULL" {
		cols, vals, set, args = cols+`, entry_id`, vals+`, ?7`, set+`, entry_id = excluded.entry_id`, append(args, v.EntryID)
	}
	res, err := r.d.Exec(`INSERT INTO `+r.table+` (`+cols+`) VALUES (`+vals+`)
		ON CONFLICT (account_id, `+r.col+`) DO UPDATE SET `+set+` WHERE `+r.table+`.changed_at <= excluded.changed_at`, args...)
	if err != nil {
		return false, db.Wrap(err)
	}
	n, _ := res.RowsAffected()
	if n > 0 {
		v.ChangedAt = at.UTC()
	}
	return n > 0, nil
}

// DeleteAt forgets the progress as of instant at, unless it changed later;
// one never saved is db.ErrNotFound.
func (r *Repo) DeleteAt(accountID, containerID uid.ID, at time.Time) error {
	res, err := r.d.Exec(`DELETE FROM `+r.table+` WHERE account_id = ? AND `+r.col+` = ? AND changed_at <= ?`, accountID, containerID, db.Ms(at))
	if err != nil {
		return db.Wrap(err)
	}
	if n, _ := res.RowsAffected(); n > 0 {
		return nil
	}
	_, err = r.Get(accountID, containerID)
	return err
}

// Finished is, by item, when the profile last finished playing it in a
// session started in the container; plays marked by hand do not count.
func (r *Repo) Finished(accountID, containerID uid.ID) (map[uid.ID]time.Time, error) {
	rows, err := r.d.Query(`SELECT item_id, MAX(played_at) FROM play WHERE `+r.col+` = ? AND account_id = ? AND finished
		GROUP BY item_id`, containerID, accountID)
	out := map[uid.ID]time.Time{}
	_, err = db.Collect(rows, err, func(s db.Scanner) (struct{}, error) {
		var id uid.ID
		var at int64
		err := s.Scan(&id, &at)
		out[id] = db.FromMs(at)
		return struct{}{}, db.Wrap(err)
	})
	return out, err
}

// Row is one row of a container's play order for a profile: a playlist's
// entry and item, with the edition it plays (nil for the default), or a
// collection's movie.
type Row struct {
	EntryID   *uid.ID
	ItemID    uid.ID
	EditionID *uid.ID
}

// chunk keeps each file lookup under SQLite's bound-variable limit.
const chunk = 500

// Current is the index of the row p is at in rows, len(rows) when the run
// is complete. The anchor row is p's entry and item, else the first row of
// its item. It is current until it was finished since p changed, or past,
// or its file is gone; then the first row after it is that was not
// finished in the run and has a file. With no anchor row, the rows from
// index Seq are those candidates. finished is the container's Finished,
// and unavailable reports the items with no file on disk.
func Current(p *Progress, rows []Row, finished map[uid.ID]time.Time, past bool,
	unavailable func([]uid.ID) (map[uid.ID]bool, error)) (int, error) {
	since := func(id uid.ID, t time.Time) bool {
		at, ok := finished[id]
		return ok && !at.Before(t)
	}
	anchor := -1
	for i := 0; p.ItemID != nil && p.EntryID != nil && anchor < 0 && i < len(rows); i++ {
		if rows[i].EntryID != nil && *rows[i].EntryID == *p.EntryID && rows[i].ItemID == *p.ItemID {
			anchor = i
		}
	}
	for i := 0; p.ItemID != nil && anchor < 0 && i < len(rows); i++ {
		if rows[i].ItemID == *p.ItemID {
			anchor = i
		}
	}
	from := min(p.Seq, len(rows))
	if anchor >= 0 {
		if !past && !since(rows[anchor].ItemID, p.ChangedAt) {
			gone, err := unavailable([]uid.ID{rows[anchor].ItemID})
			if err != nil || !gone[rows[anchor].ItemID] {
				return anchor, err
			}
		}
		from = anchor + 1
	}
	for ; from < len(rows); from += chunk {
		var ids []uid.ID
		tail := rows[from:min(from+chunk, len(rows))]
		for _, r := range tail {
			if !since(r.ItemID, p.StartedAt) {
				ids = append(ids, r.ItemID)
			}
		}
		if len(ids) == 0 {
			continue
		}
		gone, err := unavailable(ids)
		if err != nil {
			return 0, err
		}
		for i, r := range tail {
			if !since(r.ItemID, p.StartedAt) && !gone[r.ItemID] {
				return from + i, nil
			}
		}
	}
	return len(rows), nil
}
