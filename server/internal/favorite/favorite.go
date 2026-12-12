// Package favorite holds the items, collections and playlists each profile
// starred and its repository.
package favorite

import (
	"slices"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/collection"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playlist"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// The kinds of favorite that are no item: a collection and a playlist.
const (
	Collection = "collection"
	Playlist   = "playlist"
)

// Kinds are the kinds of item a profile favorites.
var Kinds = []string{item.Movie, item.Show, item.Season, item.Episode, item.Artist, item.Album, item.Song, item.Video, item.Channel}

// Takes reports whether an item of kind may be a favorite.
func Takes(kind string) bool { return slices.Contains(Kinds, kind) }

// Favorite is one item, collection or playlist an account starred, and
// when. ItemID is the id of whichever Kind names.
type Favorite struct {
	AccountID uid.ID
	ItemID    uid.ID
	Kind      string
	CreatedAt time.Time
}

// Repo persists favorites.
type Repo struct{ d db.DBTX }

// New returns a repository over d.
func New(d db.DBTX) *Repo { return &Repo{d} }

// Put stars the item as of instant at; one already starred keeps the
// instant it was first starred at.
func (r *Repo) Put(accountID, itemID uid.ID, at time.Time) error {
	_, err := r.d.Exec(`INSERT INTO favorite (account_id, item_id, created_at) VALUES (?, ?, ?)
		ON CONFLICT (account_id, item_id) DO NOTHING`, accountID, itemID, db.Ms(at))
	return db.Wrap(err)
}

// containers is the table and id column of each favorite that is no item.
var containers = map[string][2]string{Collection: {"favorite_collection", "collection_id"}, Playlist: {"favorite_playlist", "playlist_id"}}

// PutContainer stars the collection or playlist, as Kind says, as Put does an
// item.
func (r *Repo) PutContainer(kind string, accountID, id uid.ID, at time.Time) error {
	t := containers[kind]
	_, err := r.d.Exec(`INSERT INTO `+t[0]+` (account_id, `+t[1]+`, created_at) VALUES (?, ?, ?)
		ON CONFLICT (account_id, `+t[1]+`) DO NOTHING`, accountID, id, db.Ms(at))
	return db.Wrap(err)
}

// Delete unstars the item, collection or playlist the id names; with at, only
// a star made no later than at. Unstarring what is not starred is no error.
func (r *Repo) Delete(accountID, id uid.ID, at *time.Time) error {
	var until *int64
	if at != nil {
		ms := db.Ms(*at)
		until = &ms
	}
	for _, t := range append([][2]string{{"favorite", "item_id"}}, containers[Collection], containers[Playlist]) {
		if _, err := r.d.Exec(`DELETE FROM `+t[0]+` WHERE account_id = ? AND `+t[1]+` = ? AND (?3 IS NULL OR created_at <= ?3)`,
			accountID, id, until); err != nil {
			return db.Wrap(err)
		}
	}
	return nil
}

// List pages an account's favorites the audience sees, of kind unless it
// is empty, most recently starred first. A playlist is one the account
// lists and a collection one the audience may see.
func (r *Repo) List(accountID uid.ID, kind string, a item.Audience, limit, offset int) ([]*Favorite, error) {
	return r.list(accountID, kind, nil, a, limit, offset)
}

// Get is the account's favorite of the item, listed as List lists it.
func (r *Repo) Get(accountID, itemID uid.ID, a item.Audience) (*Favorite, error) {
	fs, err := r.list(accountID, "", &itemID, a, 1, 0)
	if err == nil && len(fs) == 0 {
		err = db.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return fs[0], nil
}

func (r *Repo) list(accountID uid.ID, kind string, id *uid.ID, a item.Audience, limit, offset int) ([]*Favorite, error) {
	rows, err := r.d.Query(`SELECT account_id, id, kind, created_at FROM (
			SELECT f.account_id, f.item_id AS id, item.kind AS kind, f.created_at FROM favorite f JOIN item ON item.id = f.item_id
				WHERE f.account_id = ?1 AND `+item.VisibleWhere+`
			UNION ALL
			SELECT f.account_id, f.playlist_id, 'playlist', f.created_at FROM favorite_playlist f
				WHERE f.account_id = ?1 AND f.playlist_id IN (SELECT id FROM playlist WHERE `+playlist.Reaching+`)
			UNION ALL
			SELECT f.account_id, f.collection_id, 'collection', f.created_at FROM favorite_collection f
				WHERE f.account_id = ?1 AND f.collection_id IN (SELECT c.id FROM collection c WHERE `+collection.Visible+`)
		) WHERE (?2 = '' OR kind = ?2) AND (?3 IS NULL OR id = ?3)
		ORDER BY created_at DESC, id LIMIT ?4 OFFSET ?5`,
		append([]any{accountID, kind, id, limit, offset}, a.Args()...)...)
	return db.Collect(rows, err, func(s db.Scanner) (*Favorite, error) {
		var f Favorite
		var at int64
		if err := s.Scan(&f.AccountID, &f.ItemID, &f.Kind, &at); err != nil {
			return nil, db.Wrap(err)
		}
		f.CreatedAt = db.FromMs(at)
		return &f, nil
	})
}
