// Package collection holds TMDB's franchise collections of movies, with the
// movies they hold, and their repository.
package collection

import (
	"database/sql"
	"slices"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// Collection is a server-wide set of movies, as TMDB names it.
type Collection struct {
	ID           uid.ID
	TMDBID       int64
	Name         string
	Overview     string
	PosterPath   string
	BackdropPath string
	CreatedAt    time.Time
	ModifiedAt   time.Time
}

// View is a collection as one reader sees it.
type View struct {
	Collection
	// MovieCount is how many of its movies the reader may see.
	MovieCount int
	// Unwatched and InProgress are what Repo.Watch finds of those movies
	// for one profile.
	Unwatched  int
	InProgress bool
	// Art is what it shows the reader, as ArtOf finds it.
	Art item.Art
}

// ArtOf is the address of collection c's poster, or backdrop when
// backdrop, ” for none: its own TMDB image, else its first movie's in
// Order that visible, a WHERE fragment over item, lets the reader see.
func ArtOf(c, visible string, backdrop bool) string {
	col, size, movie := "poster_path", item.PosterSize, item.PosterOf("item", "0")
	if backdrop {
		col, size, movie = "backdrop_path", item.BackdropSize, item.BackdropOf("item")
	}
	return `COALESCE('` + size + `' || NULLIF(` + c + `.` + col + `, ''), (SELECT ` + movie + ` FROM collection_movie cm JOIN item ON item.id = cm.item_id
		WHERE cm.collection_id = ` + c + `.id AND ` + visible + ` ORDER BY ` + Order + ` LIMIT 1), '')`
}

// art is the URLs of collection c's art as the audience at ?6 to ?10 sees it.
var art = `COALESCE(` + item.URLOf(ArtOf("c", item.VisibleWhere, false)) + `, ''), COALESCE(` + item.URLOf(ArtOf("c", item.VisibleWhere, true)) + `, '')`

// Date and Title order a collection's movies, over a table named item: by
// release date, a bare parsed year before the full dates of that year,
// undated (NULL) last; then by sort title. Date reads item_shown by key; a
// LEFT JOIN onto it builds the whole view.
const (
	Date  = `COALESCE((SELECT md.release_date FROM item_shown md WHERE md.item_id = item.id), CAST(item.parsed_year AS TEXT))`
	Title = `item.sort_title`
)

// Order is the one order of a collection's movies, over the tables Date
// and Title name.
const Order = Date + ` IS NULL, ` + Date + `, ` + Title + ` COLLATE NOCASE, item.id`

// Repo persists collections and their movies.
type Repo struct{ d db.DBTX }

// New returns a repository over d.
func New(d db.DBTX) *Repo { return &Repo{d} }

const cols = `c.id, c.tmdb_id, c.name, c.overview, c.poster_path, c.backdrop_path, c.created_at, c.modified_at`

func scanInto(s db.Scanner, c *Collection, more ...any) error {
	var overview, poster, backdrop sql.NullString
	var created, modified int64
	if err := s.Scan(append([]any{&c.ID, &c.TMDBID, &c.Name, &overview, &poster, &backdrop, &created, &modified}, more...)...); err != nil {
		return db.Wrap(err)
	}
	c.Overview, c.PosterPath, c.BackdropPath = overview.String, poster.String, backdrop.String
	c.CreatedAt, c.ModifiedAt = db.FromMs(created), db.FromMs(modified)
	return nil
}

// PutTMDB inserts or updates the collection c.TMDBID names and fills ID.
// An empty overview keeps the stored one.
func (r *Repo) PutTMDB(c *Collection) error {
	now := time.Now().UTC().Truncate(time.Millisecond)
	c.ModifiedAt = now
	err := r.d.QueryRow(`INSERT INTO collection (id, tmdb_id, name, overview, poster_path, backdrop_path, created_at, modified_at)
		VALUES (?,?,?,?,?,?,?,?)
		ON CONFLICT(tmdb_id) DO UPDATE SET name=excluded.name, overview=COALESCE(excluded.overview, collection.overview),
			poster_path=excluded.poster_path, backdrop_path=excluded.backdrop_path, modified_at=excluded.modified_at
		RETURNING id`, uid.New(), c.TMDBID, c.Name, db.NullStr(c.Overview), db.NullStr(c.PosterPath), db.NullStr(c.BackdropPath),
		db.Ms(now), db.Ms(now)).Scan(&c.ID)
	return db.Wrap(err)
}

// Get returns one collection, whoever may see it, or db.ErrNotFound.
func (r *Repo) Get(id uid.ID) (*Collection, error) {
	var c Collection
	if err := scanInto(r.d.QueryRow(`SELECT `+cols+` FROM collection c WHERE c.id = ?`, id), &c); err != nil {
		return nil, err
	}
	return &c, nil
}

// visibleCount counts collection c's movies the audience bound at ?6 to
// ?10 may see.
var visibleCount = `(SELECT COUNT(*) FROM collection_movie cm JOIN item ON item.id = cm.item_id
	WHERE cm.collection_id = c.id AND ` + item.VisibleWhere + `)`

// Visible keeps, over the collection table as c, the collections the
// audience at ?6 to ?10 may see: while the metadata settings use remote
// data, those holding at least two movies, and for a kid or an adult hiding
// kids' content only those holding a movie it may see.
var Visible = `(SELECT use_remote FROM metadata_setting) AND (SELECT COUNT(*) FROM collection_movie n WHERE n.collection_id = c.id) >= 2
	AND (?6 = 0 OR ` + visibleCount + ` > 0)`

// seen is Visible, with ?2 narrowing to one collection and ?5 to those
// holding one movie, NULL meaning any.
var seen = Visible + `
	AND (?2 IS NULL OR c.id = ?2)
	AND (?5 IS NULL OR EXISTS (SELECT 1 FROM collection_movie x WHERE x.collection_id = c.id AND x.item_id = ?5))`

// Count is how many collections List matches, ignoring limit and offset.
func (r *Repo) Count(a item.Audience) (n int, err error) {
	return n, db.Wrap(r.d.QueryRow(`SELECT COUNT(*) FROM collection c WHERE `+seen, append([]any{nil, nil, 0, 0, nil}, a.Args()...)...).Scan(&n))
}

func (r *Repo) views(id, movieID *uid.ID, a item.Audience, limit, offset int) ([]*View, error) {
	rows, err := r.d.Query(`SELECT `+cols+`, `+visibleCount+`, `+art+` FROM collection c WHERE `+seen+`
		ORDER BY c.name COLLATE NOCASE, c.id LIMIT ?3 OFFSET ?4`, append([]any{nil, id, limit, offset, movieID}, a.Args()...)...)
	return db.Collect(rows, err, func(s db.Scanner) (*View, error) {
		var v View
		if err := scanInto(rows, &v.Collection, &v.MovieCount, &v.Art.Poster, &v.Art.Backdrop); err != nil {
			return nil, err
		}
		return &v, nil
	})
}

// Watch fills in each view's Unwatched and InProgress for the account, nil
// for none: of the collection's movies the audience may see, those the
// account has not marked watched, and whether one has a resume position.
func (r *Repo) Watch(account *uid.ID, a item.Audience, views ...*View) error {
	for _, v := range views {
		var going int
		err := r.d.QueryRow(`SELECT COALESCE(SUM(COALESCE(w.watched, 0) = 0), 0), COALESCE(MAX(COALESCE(w.position_ms, 0) > 0), 0)
			FROM collection_movie cm JOIN item ON item.id = cm.item_id
			LEFT JOIN watch_state w ON w.account_id = ?11 AND w.item_id = item.id
			WHERE cm.collection_id = ?1 AND `+item.VisibleWhere, append(append([]any{v.ID, nil, nil, nil, nil}, a.Args()...), account)...).
			Scan(&v.Unwatched, &going)
		if err != nil {
			return db.Wrap(err)
		}
		v.InProgress = going == 1
	}
	return nil
}

// Art is collection id's art as the audience sees it, whoever may see the
// collection.
func (r *Repo) Art(id uid.ID, a item.Audience) (item.Art, error) {
	var out item.Art
	err := r.d.QueryRow(`SELECT `+art+` FROM collection c WHERE c.id = ?1`, append([]any{id, nil, nil, nil, nil}, a.Args()...)...).
		Scan(&out.Poster, &out.Backdrop)
	return out, db.Wrap(err)
}

// List pages by name the collections the audience may see.
func (r *Repo) List(a item.Audience, limit, offset int) ([]*View, error) {
	return r.views(nil, nil, a, limit, offset)
}

// Seen returns one collection the audience may see, else db.ErrNotFound.
func (r *Repo) Seen(id uid.ID, a item.Audience) (*View, error) {
	vs, err := r.views(&id, nil, a, 1, 0)
	if err == nil && len(vs) == 0 {
		err = db.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return vs[0], nil
}

// ForMovie lists by name the collections holding the movie that the
// audience may see.
func (r *Repo) ForMovie(movieID uid.ID, a item.Audience) ([]*View, error) {
	return r.views(nil, &movieID, a, -1, 0)
}

// franchise is the candidates of NextMovie and MovieNeighbors: the movies
// of id's collection while the metadata settings use remote data, taken in
// Order.
const franchise = `FROM collection_movie cm JOIN item ON item.id = cm.item_id
		WHERE cm.collection_id = (SELECT x.collection_id FROM collection_movie x
			WHERE x.item_id = ?1 AND (SELECT use_remote FROM metadata_setting))`

// NextMovie is, as item.Repo.Next finds it, the movie after id in its
// collection; nil for a movie in none.
func (r *Repo) NextMovie(id uid.ID, a item.Audience) (*uid.ID, error) {
	return item.New(r.d).Next(franchise, Order, id, a)
}

// MovieNeighbors are, as item.Repo.Neighbors finds them, the movies before
// and after id in its collection; nil for a movie in none.
func (r *Repo) MovieNeighbors(id uid.ID, a item.Audience) (prev, next *uid.ID, err error) {
	return item.New(r.d).Neighbors(franchise, Order, id, a)
}

// Movies pages the ids of a collection's movies the audience may see, in
// Order.
func (r *Repo) Movies(id uid.ID, a item.Audience, limit, offset int) ([]uid.ID, error) {
	rows, err := r.d.Query(`SELECT item.id FROM collection_movie cm JOIN item ON item.id = cm.item_id
		WHERE cm.collection_id = ?1 AND `+item.VisibleWhere+`
		ORDER BY `+Order+` LIMIT ?3 OFFSET ?4`,
		append([]any{id, nil, limit, offset, nil}, a.Args()...)...)
	return db.Collect(rows, err, func(s db.Scanner) (uid.ID, error) {
		var v uid.ID
		return v, db.Wrap(s.Scan(&v))
	})
}

// Around is up to n of a collection's movies other than movieID that the
// audience may see, in Movies order: those nearest movieID, half before it
// and half after, a side short of its half giving the rest to the other.
// movieID places the window even when the audience may not see it.
func (r *Repo) Around(id, movieID uid.ID, a item.Audience, n int) ([]uid.ID, error) {
	all, err := r.Movies(id, item.Audience{}, -1, 0)
	if err != nil {
		return nil, err
	}
	seen, err := r.Movies(id, a, -1, 0)
	if err != nil {
		return nil, err
	}
	var others []uid.ID
	at := 0
	for _, m := range all {
		if m == movieID {
			at = len(others)
		} else if slices.Contains(seen, m) {
			others = append(others, m)
		}
	}
	lo := max(min(at-n/2, len(others)-n), 0)
	return others[lo:min(lo+n, len(others))], nil
}

// SetTMDBMovie makes collectionID the movie's only collection, or leaves it
// in none for nil. A collection left empty is deleted.
func (r *Repo) SetTMDBMovie(movieID uid.ID, collectionID *uid.ID) error {
	return db.InTx(r.d, func(d db.DBTX) error {
		if _, err := d.Exec(`DELETE FROM collection_movie WHERE item_id = ? AND collection_id IS NOT ?`, movieID, collectionID); err != nil {
			return db.Wrap(err)
		}
		if collectionID == nil {
			return nil
		}
		_, err := d.Exec(`INSERT OR IGNORE INTO collection_movie (collection_id, item_id) VALUES (?, ?)`, *collectionID, movieID)
		return db.Wrap(err)
	})
}
