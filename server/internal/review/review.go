// Package review holds the identity reviews a scan raises: the titles, and
// the files no title could be made for, whose identity it would not decide
// alone, each with the evidence an admin needs to decide it.
package review

import (
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// Reasons a review is raised for.
const (
	// ConflictingIdentity: the ids a title's names and tags state name
	// different titles, or another title than its match.
	ConflictingIdentity = "conflicting_identity"
	// InvalidIdentity: a stated id is malformed or unknown to its provider.
	InvalidIdentity = "invalid_identity"
	// TiedCandidates: several provider titles fit the name equally well.
	TiedCandidates = "tied_candidates"
	// ConflictingYears: a show's episode files name different premiere years.
	ConflictingYears = "conflicting_years"
	// AmbiguousMove: a file gone from disk looks like several new ones, or
	// several gone files like one new one.
	AmbiguousMove = "ambiguous_move"
	// NoMatch: the provider has no title of this name.
	NoMatch = "no_match"
	// Unrecognized: a file whose name places it under no title.
	Unrecognized = "unrecognized"
)

// OfIdentity are the reasons that question which title an item is; a
// match made by hand answers them.
var OfIdentity = []string{ConflictingIdentity, InvalidIdentity, TiedCandidates, ConflictingYears, NoMatch}

// Evidence roles.
const (
	Current   = "current"   // the match the title has
	Stated    = "stated"    // what a name or tag states
	Candidate = "candidate" // a title or file it could be
)

// Review is one title, or one file without a title, that needs an admin.
type Review struct {
	ID         uid.ID
	CreatedAt  time.Time
	ModifiedAt time.Time
	LibraryID  uid.ID
	// ItemID is the title; nil for a file no title was made for, which
	// Path then names.
	ItemID      *uid.ID
	Path        string
	Reason      string
	RaisedAt    time.Time
	DismissedAt *time.Time
	Evidence    []Evidence
	// ItemKind and Title describe the title on every read.
	ItemKind, Title string
}

// Evidence is one fact a review rests on. Only the fields that apply are
// set: a provider id, what the provider calls it, or the path stating it.
type Evidence struct {
	Role       string
	Provider   string // tmdb, tvdb, imdb or musicbrainz
	ExternalID string
	Title      string
	Year       *int
	Countries  []string // ISO 3166-1 alpha-2 codes
	Path       string
}

// Filter narrows List. Zero values mean no constraint.
type Filter struct {
	LibraryID *uid.ID
	Reason    string
	// Dismissed keeps only dismissed reviews, or only open ones; nil keeps both.
	Dismissed *bool
}

// Repo persists reviews and their evidence.
type Repo struct{ d db.DBTX }

// New returns a repository over d.
func New(d db.DBTX) *Repo { return &Repo{d} }

const cols = `r.id, r.library_id, r.item_id, r.path, r.reason, r.raised_at, r.dismissed_at, COALESCE(i.kind, ''),
	COALESCE((SELECT m.title FROM item_shown m WHERE m.item_id = i.id), i.parsed_title, ''), r.created_at, r.modified_at`

const from = ` FROM identity_review r LEFT JOIN item i ON i.id = r.item_id `

func scan(s db.Scanner) (*Review, error) {
	var r Review
	var dismissed sql.NullInt64
	var path sql.NullString
	var raised, created, modified int64
	if err := s.Scan(&r.ID, &r.LibraryID, &r.ItemID, &path, &r.Reason, &raised, &dismissed, &r.ItemKind, &r.Title, &created, &modified); err != nil {
		return nil, db.Wrap(err)
	}
	r.CreatedAt, r.ModifiedAt = db.FromMs(created), db.FromMs(modified)
	r.Path, r.RaisedAt, r.DismissedAt = path.String, db.FromMs(raised), db.FromNullMs(dismissed)
	return &r, nil
}

func (r *Repo) evidence(rv *Review) error {
	rows, err := r.d.Query(`SELECT role, provider, external_id, title, year, path,
		(SELECT group_concat(country, ',' ORDER BY position) FROM identity_evidence_country WHERE identity_evidence_id = e.id)
		FROM identity_evidence e WHERE review_id = ? ORDER BY position`, rv.ID)
	rv.Evidence, err = db.Collect(rows, err, func(s db.Scanner) (Evidence, error) {
		var e Evidence
		var provider, external, title, path, countries sql.NullString
		var year sql.NullInt64
		err := s.Scan(&e.Role, &provider, &external, &title, &year, &path, &countries)
		e.Provider, e.ExternalID, e.Title, e.Path = provider.String, external.String, title.String, path.String
		if countries.String != "" {
			e.Countries = strings.Split(countries.String, ",")
		}
		if year.Valid {
			y := int(year.Int64)
			e.Year = &y
		}
		return e, db.Wrap(err)
	})
	return err
}

// Get returns one review with its evidence, or db.ErrNotFound.
func (r *Repo) Get(id uid.ID) (*Review, error) {
	rv, err := scan(r.d.QueryRow(`SELECT `+cols+from+`WHERE r.id = ?`, id))
	if err != nil {
		return nil, err
	}
	return rv, r.evidence(rv)
}

// kept is the condition for the reviews a Filter keeps, its fields in order.
const kept = `WHERE (?1 IS NULL OR r.library_id = ?1) AND (?2 = '' OR r.reason = ?2) AND (?3 IS NULL OR (r.dismissed_at IS NOT NULL) = ?3)`

// List returns the reviews f keeps with their evidence, newest first.
func (r *Repo) List(f Filter) ([]*Review, error) {
	rows, err := r.d.Query(`SELECT `+cols+from+kept+` ORDER BY r.raised_at DESC, r.id DESC`, f.LibraryID, f.Reason, f.Dismissed)
	out, err := db.Collect(rows, err, scan)
	for _, rv := range out {
		if err == nil {
			err = r.evidence(rv)
		}
	}
	return out, err
}

// Count counts the reviews List returns.
func (r *Repo) Count(f Filter) (int, error) {
	var n int
	err := r.d.QueryRow(`SELECT COUNT(*)`+from+kept, f.LibraryID, f.Reason, f.Dismissed).Scan(&n)
	return n, db.Wrap(err)
}

// SetDismissed dismisses a review at at, or with nil opens it again, by by.
func (r *Repo) SetDismissed(id uid.ID, at *time.Time, by *uid.ID) error {
	return db.ExecOne(r.d, `UPDATE identity_review SET dismissed_at = ?, modified_at = ?, modified_by = ? WHERE id = ?`, db.NullMs(at), db.Ms(now()), by, id)
}

func now() time.Time { return db.Now() }

// Raise records rv, of an item or else of a path, with its evidence. A
// review of the same subject and reason is kept, with when it was raised
// and whether it was dismissed, and takes the new evidence.
func (r *Repo) Raise(rv *Review) error {
	t := db.Ms(now())
	return db.InTx(r.d, func(d db.DBTX) error {
		err := d.QueryRow(`SELECT id FROM identity_review WHERE reason = ?1 AND (item_id = ?2 OR ?2 IS NULL AND item_id IS NULL
			AND library_id = ?3 AND path = ?4)`, rv.Reason, rv.ItemID, rv.LibraryID, rv.Path).Scan(&rv.ID)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			var path any
			if rv.ItemID == nil {
				path = rv.Path
			}
			if rv.ID.IsZero() {
				rv.ID = uid.New()
			}
			if _, err := d.Exec(`INSERT INTO identity_review (id, library_id, item_id, path, reason, raised_at, created_at, modified_at)
				VALUES (?,?,?,?,?,?,?,?)`, rv.ID, rv.LibraryID, rv.ItemID, path, rv.Reason, db.Ms(rv.RaisedAt), t, t); err != nil {
				return db.Wrap(err)
			}
		case err != nil:
			return db.Wrap(err)
		}
		if _, err := d.Exec(`DELETE FROM identity_evidence WHERE review_id = ?`, rv.ID); err != nil {
			return db.Wrap(err)
		}
		for i, e := range rv.Evidence {
			id := uid.New()
			if _, err := d.Exec(`INSERT INTO identity_evidence (id, review_id, position, role, provider, external_id, title, year, path,
				created_at, modified_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`, id, rv.ID, i, e.Role, db.NullStr(e.Provider),
				db.NullStr(e.ExternalID), db.NullStr(e.Title), e.Year, db.NullStr(e.Path), t, t); err != nil {
				return db.Wrap(err)
			}
			for j, c := range e.Countries {
				if _, err := d.Exec(`INSERT INTO identity_evidence_country (identity_evidence_id, position, country) VALUES (?,?,?)`,
					id, j, c); err != nil {
					return db.Wrap(err)
				}
			}
		}
		return nil
	})
}

// Settle deletes the item's reviews of these reasons but the one of
// reason keep; "" keeps none.
func (r *Repo) Settle(itemID uid.ID, keep string, reasons ...string) error {
	for _, reason := range reasons {
		if reason == keep {
			continue
		}
		if _, err := r.d.Exec(`DELETE FROM identity_review WHERE item_id = ? AND reason = ?`, itemID, reason); err != nil {
			return db.Wrap(err)
		}
	}
	return nil
}

// Sweep deletes the library's reviews of reason that are not among keep.
func (r *Repo) Sweep(libraryID uid.ID, reason string, keep []uid.ID) error {
	in, args := db.In(keep)
	_, err := r.d.Exec(`DELETE FROM identity_review WHERE library_id = ? AND reason = ? AND id NOT IN `+in,
		append([]any{libraryID, reason}, args...)...)
	return db.Wrap(err)
}
