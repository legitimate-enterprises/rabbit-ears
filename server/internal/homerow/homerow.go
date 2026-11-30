// Package homerow holds where each profile puts the rows of its Home after
// Continue watching, and whether it shows each, and its repository.
package homerow

import (
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// Row is one kind of Home row, as service.HomeRow names its kinds.
type Row struct {
	Kind    string
	Enabled bool
}

// Repo persists profiles' Home rows.
type Repo struct{ d db.DBTX }

// New returns a repository over d.
func New(d db.DBTX) *Repo { return &Repo{d} }

// List is every kind of the account's Home rows, in its order: those it
// stored first, then the rest, on, in Home's own order.
func (r *Repo) List(accountID uid.ID) ([]Row, error) {
	rows, err := r.d.Query(`SELECT kind, enabled FROM profile_home_row WHERE account_id = ? ORDER BY position`, accountID)
	return db.Collect(rows, err, func(s db.Scanner) (Row, error) {
		var v Row
		return v, db.Wrap(s.Scan(&v.Kind, &v.Enabled))
	})
}

// Replace stores rows, in order, as the account's Home rows, in place of
// what it stored before; a kind not among them takes its default.
func (r *Repo) Replace(accountID uid.ID, rows []Row) error {
	return db.InTx(r.d, func(d db.DBTX) error {
		if _, err := d.Exec(`DELETE FROM home_row WHERE account_id = ?`, accountID); err != nil {
			return db.Wrap(err)
		}
		for i, v := range rows {
			if _, err := d.Exec(`INSERT INTO home_row (account_id, kind, position, enabled) VALUES (?, ?, ?, ?)`,
				accountID, v.Kind, i, v.Enabled); err != nil {
				return db.Wrap(err)
			}
		}
		return nil
	})
}
