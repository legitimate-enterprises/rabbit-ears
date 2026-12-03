// Package offer holds an adult's offer of a profile of their household to
// whoever holds an email, and its repository.
package offer

import (
	"errors"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// Offer puts ProfileID, of household HouseholdID, into the own household of
// the adult who holds Email once they accept it. Nothing of it changes once
// sent.
type Offer struct {
	ID          uid.ID
	ProfileID   uid.ID
	HouseholdID uid.ID
	FromID      uid.ID
	Email       string
	ExpiresAt   time.Time
	CreatedAt   time.Time
	ModifiedAt  time.Time
	CreatedBy   *uid.ID
	ModifiedBy  *uid.ID
}

// Repo persists offers and declines.
type Repo struct{ d db.DBTX }

// New returns a repository over d.
func New(d db.DBTX) *Repo { return &Repo{d} }

const cols = `id, profile_id, household_id, from_id, email, expires_at, created_at, modified_at, created_by, modified_by`

func scan(s db.Scanner) (*Offer, error) {
	var o Offer
	var expires, created, modified int64
	if err := s.Scan(&o.ID, &o.ProfileID, &o.HouseholdID, &o.FromID, &o.Email, &expires, &created, &modified, &o.CreatedBy,
		&o.ModifiedBy); err != nil {
		return nil, db.Wrap(err)
	}
	o.ExpiresAt, o.CreatedAt, o.ModifiedAt = db.FromMs(expires), db.FromMs(created), db.FromMs(modified)
	return &o, nil
}

// Send stores o, minting its ID unless set, and returns it; when its
// household has one of the profile to its email that has not expired, it
// returns that one instead. It reads nothing of whoever holds the email.
// An ID in use is db.ErrConflict.
func (r *Repo) Send(o *Offer, now time.Time, by *uid.ID) (*Offer, error) {
	var out *Offer
	return out, db.InTx(r.d, func(d db.DBTX) error {
		const same = `profile_id = ? AND household_id = ? AND email = ?`
		if _, err := d.Exec(`DELETE FROM profile_offer WHERE `+same+` AND expires_at <= ?`, o.ProfileID, o.HouseholdID, o.Email,
			db.Ms(now)); err != nil {
			return db.Wrap(err)
		}
		got, err := scan(d.QueryRow(`SELECT `+cols+` FROM profile_offer WHERE `+same, o.ProfileID, o.HouseholdID, o.Email))
		if err == nil {
			out = got
			return nil
		}
		if !errors.Is(err, db.ErrNotFound) {
			return err
		}
		if o.ID.IsZero() {
			o.ID = uid.New()
		}
		o.CreatedAt, o.ModifiedAt, o.CreatedBy, o.ModifiedBy = now, now, by, by
		_, err = d.Exec(`INSERT INTO profile_offer (`+cols+`) VALUES (?,?,?,?,?,?,?,?,?,?)`, o.ID, o.ProfileID, o.HouseholdID, o.FromID,
			o.Email, db.Ms(o.ExpiresAt), db.Ms(now), db.Ms(now), by, by)
		out = o
		return db.Wrap(err)
	})
}

// Get returns one offer or db.ErrNotFound.
func (r *Repo) Get(id uid.ID) (*Offer, error) {
	return scan(r.d.QueryRow(`SELECT `+cols+` FROM profile_offer WHERE id = ?`, id))
}

// From lists the offers of a household's profiles that have not expired at
// now, newest first.
func (r *Repo) From(householdID uid.ID, now time.Time) ([]*Offer, error) {
	rows, err := r.d.Query(`SELECT `+cols+` FROM profile_offer WHERE household_id = ? AND expires_at > ? ORDER BY created_at DESC, id DESC`,
		householdID, db.Ms(now))
	return db.Collect(rows, err, scan)
}

// Received lists the offers to the email of the adult accountID, but their
// own, that have not expired at now and they have not declined, newest
// first.
func (r *Repo) Received(accountID uid.ID, email string, now time.Time) ([]*Offer, error) {
	rows, err := r.d.Query(`SELECT `+cols+` FROM profile_offer o WHERE email = ?2 AND from_id <> ?1 AND expires_at > ?3
		AND NOT EXISTS (SELECT 1 FROM profile_offer_decline x WHERE x.account_id = ?1 AND x.offer_id = o.id)
		ORDER BY created_at DESC, id DESC`, accountID, email, db.Ms(now))
	return db.Collect(rows, err, scan)
}

// Decline records the adult's decline of an offer; declining twice is a
// no-op.
func (r *Repo) Decline(accountID, offerID uid.ID, now time.Time) error {
	_, err := r.d.Exec(`INSERT OR IGNORE INTO profile_offer_decline (account_id, offer_id, created_at) VALUES (?,?,?)`,
		accountID, offerID, db.Ms(now))
	return db.Wrap(err)
}

// Delete removes an offer and its declines.
func (r *Repo) Delete(id uid.ID) error {
	return db.ExecOne(r.d, `DELETE FROM profile_offer WHERE id = ?`, id)
}

// DeleteOf removes the offers of a profile, made from one household or, for
// nil, from any.
func (r *Repo) DeleteOf(profileID uid.ID, householdID *uid.ID) error {
	_, err := r.d.Exec(`DELETE FROM profile_offer WHERE profile_id = ?1 AND (?2 IS NULL OR household_id = ?2)`, profileID, householdID)
	return db.Wrap(err)
}

// Expire removes the offers that expired by now, and reports how many.
func (r *Repo) Expire(now time.Time) (int64, error) {
	res, err := r.d.Exec(`DELETE FROM profile_offer WHERE expires_at <= ?`, db.Ms(now))
	if err != nil {
		return 0, db.Wrap(err)
	}
	return res.RowsAffected()
}
