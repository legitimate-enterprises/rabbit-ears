// Package mediarequest holds requests for titles outside the library, with
// their seasons and requesters, and their repository.
package mediarequest

import (
	"database/sql"
	"time"

	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// Request statuses.
const (
	Pending    = "pending"
	Approved   = "approved"
	Declined   = "declined"
	Processing = "processing"
	Failed     = "failed"
	Available  = "available"
)

// Season is one season of a requested show.
type Season struct {
	Number    int
	Available bool
}

// Requester is an account that asked for the title.
type Requester struct {
	AccountID uid.ID
	CreatedAt time.Time
}

// Request is the one request for a title, Kind "movie" or "show". Title,
// ReleaseDate and PosterPath are TMDB's at creation. Seasons and
// Requesters are read with the request but written through their own
// methods.
type Request struct {
	ID                                                          uid.ID
	Kind                                                        string
	TMDBID                                                      int64
	TVDBID                                                      *int64
	Title, ReleaseDate, PosterPath, Status, Reason, ExternalRef string
	ImportedAt                                                  *time.Time
	Seasons                                                     []Season
	Requesters                                                  []Requester
	CreatedAt, ModifiedAt                                       time.Time
}

// Filter narrows List; a zero field does not.
type Filter struct {
	Status    string
	Requester *uid.ID
	// Open leaves out declined and available requests.
	Open bool
}

// Repo persists requests.
type Repo struct{ d db.DBTX }

// New returns a repository over d.
func New(d db.DBTX) *Repo { return &Repo{d} }

const cols = `id, kind, tmdb_id, tvdb_id, title, COALESCE(release_date, ''), COALESCE(poster_path, ''), status, COALESCE(reason, ''),
	COALESCE(external_ref, ''), imported_at, created_at, modified_at`

func scan(s db.Scanner) (*Request, error) {
	var q Request
	var imported sql.NullInt64
	var created, modified int64
	if err := s.Scan(&q.ID, &q.Kind, &q.TMDBID, &q.TVDBID, &q.Title, &q.ReleaseDate, &q.PosterPath, &q.Status, &q.Reason,
		&q.ExternalRef, &imported, &created, &modified); err != nil {
		return nil, db.Wrap(err)
	}
	q.ImportedAt = db.FromNullMs(imported)
	q.CreatedAt, q.ModifiedAt = db.FromMs(created), db.FromMs(modified)
	return &q, nil
}

// load fills in the seasons and requesters of qs.
func (r *Repo) load(qs []*Request) error {
	if len(qs) == 0 {
		return nil
	}
	byID := make(map[uid.ID]*Request, len(qs))
	ids := make([]uid.ID, len(qs))
	for i, q := range qs {
		byID[q.ID], ids[i] = q, q.ID
	}
	in, args := db.In(ids)
	rows, err := r.d.Query(`SELECT request_id, season_number, available FROM media_request_season WHERE request_id IN `+in+
		` ORDER BY season_number`, args...)
	if _, err := db.Collect(rows, err, func(s db.Scanner) (struct{}, error) {
		var id uid.ID
		var v Season
		if err := s.Scan(&id, &v.Number, &v.Available); err != nil {
			return struct{}{}, db.Wrap(err)
		}
		byID[id].Seasons = append(byID[id].Seasons, v)
		return struct{}{}, nil
	}); err != nil {
		return err
	}
	rows, err = r.d.Query(`SELECT request_id, account_id, created_at FROM media_request_requester WHERE request_id IN `+in+
		` ORDER BY created_at, account_id`, args...)
	_, err = db.Collect(rows, err, func(s db.Scanner) (struct{}, error) {
		var id uid.ID
		var v Requester
		var at int64
		if err := s.Scan(&id, &v.AccountID, &at); err != nil {
			return struct{}{}, db.Wrap(err)
		}
		v.CreatedAt = db.FromMs(at)
		byID[id].Requesters = append(byID[id].Requesters, v)
		return struct{}{}, nil
	})
	return err
}

func (r *Repo) one(where string, args ...any) (*Request, error) {
	q, err := scan(r.d.QueryRow(`SELECT `+cols+` FROM media_request WHERE `+where, args...))
	if err != nil {
		return nil, err
	}
	return q, r.load([]*Request{q})
}

// Create stores q with its seasons, minting its ID unless set, and makes by
// its first requester. A title that already has a request is
// db.ErrConflict.
func (r *Repo) Create(q *Request, by uid.ID) error {
	if q.ID.IsZero() {
		q.ID = uid.New()
	}
	now := db.Now()
	return db.InTx(r.d, func(d db.DBTX) error {
		if _, err := d.Exec(`INSERT INTO media_request (id, kind, tmdb_id, tvdb_id, title, release_date, poster_path, status, reason,
			external_ref, imported_at, created_at, modified_at, created_by, modified_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			q.ID, q.Kind, q.TMDBID, q.TVDBID, q.Title, db.NullStr(q.ReleaseDate), db.NullStr(q.PosterPath), q.Status, db.NullStr(q.Reason),
			db.NullStr(q.ExternalRef), db.NullMs(q.ImportedAt), db.Ms(now), db.Ms(now), by, by); err != nil {
			return db.Wrap(err)
		}
		for _, s := range q.Seasons {
			if _, err := d.Exec(`INSERT INTO media_request_season (request_id, season_number, available) VALUES (?,?,?)`,
				q.ID, s.Number, s.Available); err != nil {
				return db.Wrap(err)
			}
		}
		if _, err := d.Exec(`INSERT INTO media_request_requester (request_id, account_id, created_at) VALUES (?,?,?)`,
			q.ID, by, db.Ms(now)); err != nil {
			return db.Wrap(err)
		}
		q.CreatedAt, q.ModifiedAt = now, now
		q.Requesters = []Requester{{AccountID: by, CreatedAt: now}}
		return nil
	})
}

// Get returns one request or db.ErrNotFound.
func (r *Repo) Get(id uid.ID) (*Request, error) { return r.one(`id = ?`, id) }

// ByTitle returns the request for a title or db.ErrNotFound.
func (r *Repo) ByTitle(kind string, tmdbID int64) (*Request, error) {
	return r.one(`kind = ? AND tmdb_id = ?`, kind, tmdbID)
}

// ByTitles returns the requests that exist for titles of one kind.
func (r *Repo) ByTitles(kind string, tmdbIDs []int64) ([]*Request, error) {
	if len(tmdbIDs) == 0 {
		return nil, nil
	}
	args := []any{kind}
	marks := ""
	for _, id := range tmdbIDs {
		args, marks = append(args, id), marks+"?,"
	}
	rows, err := r.d.Query(`SELECT `+cols+` FROM media_request WHERE kind = ? AND tmdb_id IN (`+marks[:len(marks)-1]+`)`, args...)
	qs, err := db.Collect(rows, err, scan)
	if err != nil {
		return nil, err
	}
	return qs, r.load(qs)
}

// List returns the requests f selects, newest first.
func (r *Repo) List(f Filter) ([]*Request, error) {
	where, args := `1`, []any{}
	if f.Status != "" {
		where, args = where+` AND status = ?`, append(args, f.Status)
	}
	if f.Requester != nil {
		where, args = where+` AND EXISTS (SELECT 1 FROM media_request_requester x WHERE x.request_id = media_request.id AND x.account_id = ?)`,
			append(args, *f.Requester)
	}
	if f.Open {
		where += ` AND status NOT IN ('declined', 'available')`
	}
	rows, err := r.d.Query(`SELECT `+cols+` FROM media_request WHERE `+where+` ORDER BY created_at DESC, id DESC`, args...)
	qs, err := db.Collect(rows, err, scan)
	if err != nil {
		return nil, err
	}
	return qs, r.load(qs)
}

// Update writes q's scalar columns, changed by by; db.ErrNotFound when it
// is gone. Kind, TMDBID, Seasons and Requesters stay as they are.
func (r *Repo) Update(q *Request, by *uid.ID) error {
	now := db.Now()
	if err := db.ExecOne(r.d, `UPDATE media_request SET tvdb_id = ?, title = ?, release_date = ?, poster_path = ?, status = ?, reason = ?,
		external_ref = ?, imported_at = ?, modified_at = ?, modified_by = ? WHERE id = ?`,
		q.TVDBID, q.Title, db.NullStr(q.ReleaseDate), db.NullStr(q.PosterPath), q.Status, db.NullStr(q.Reason), db.NullStr(q.ExternalRef),
		db.NullMs(q.ImportedAt), db.Ms(now), by, q.ID); err != nil {
		return err
	}
	q.ModifiedAt = now
	return nil
}

// AddRequester makes account a requester of the request at at; one
// already is stays as it is.
func (r *Repo) AddRequester(id, account uid.ID, at time.Time) error {
	_, err := r.d.Exec(`INSERT INTO media_request_requester (request_id, account_id, created_at) VALUES (?,?,?)
		ON CONFLICT (request_id, account_id) DO NOTHING`, id, account, db.Ms(at))
	return db.Wrap(err)
}

// RemoveRequester withdraws account's request and returns how many
// requesters are left.
func (r *Repo) RemoveRequester(id, account uid.ID) (left int, err error) {
	return left, db.InTx(r.d, func(d db.DBTX) error {
		if _, err := d.Exec(`DELETE FROM media_request_requester WHERE request_id = ? AND account_id = ?`, id, account); err != nil {
			return db.Wrap(err)
		}
		return db.Wrap(d.QueryRow(`SELECT COUNT(*) FROM media_request_requester WHERE request_id = ?`, id).Scan(&left))
	})
}

// AddSeasons adds the seasons the request lacks, unavailable, and returns
// how many it added.
func (r *Repo) AddSeasons(id uid.ID, numbers []int) (added int, err error) {
	return added, db.InTx(r.d, func(d db.DBTX) error {
		added = 0
		for _, n := range numbers {
			res, err := d.Exec(`INSERT INTO media_request_season (request_id, season_number) VALUES (?,?)
				ON CONFLICT (request_id, season_number) DO NOTHING`, id, n)
			if err != nil {
				return db.Wrap(err)
			}
			c, _ := res.RowsAffected()
			added += int(c)
		}
		return nil
	})
}

// SetSeasonAvailable flags a season available; db.ErrNotFound when the
// request has no such season.
func (r *Repo) SetSeasonAvailable(id uid.ID, number int) error {
	return db.ExecOne(r.d, `UPDATE media_request_season SET available = 1 WHERE request_id = ? AND season_number = ?`, id, number)
}

// Delete removes a request with its seasons and requesters.
func (r *Repo) Delete(id uid.ID) error {
	return db.ExecOne(r.d, `DELETE FROM media_request WHERE id = ?`, id)
}
