// Package devicelink holds the links by which a TV is signed in with a code
// an adult approves elsewhere, and their repository.
package devicelink

import (
	"database/sql"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// Statuses. Expired is never stored: StatusAt derives it.
const (
	Pending  = "pending"
	Approved = "approved"
	Denied   = "denied"
	Expired  = "expired"
)

// Link is one device's request to be signed in. It is decided once, and an
// approved link hands its device token over once (CollectedAt).
type Link struct {
	ID            uid.ID
	Code          string
	PollTokenHash string
	DeviceName    string
	Platform      string
	Source        string  // the asking device's address, for the per-address limit
	Status        string  // as decided: Pending, Approved or Denied
	AccountID     *uid.ID // the adult who decided
	HouseholdID   *uid.ID // that adult's household
	DeviceID      *uid.ID // the device it signed in, while that device exists
	DecidedAt     *time.Time
	CollectedAt   *time.Time
	ExpiresAt     time.Time
	CreatedAt     time.Time
	ModifiedAt    time.Time

	// FromHomeNetwork is a device that asked from the server's own network.
	FromHomeNetwork bool
}

// StatusAt is the status a client sees at now: a pending link, or an
// approved one never collected, is Expired from ExpiresAt on.
func (l *Link) StatusAt(now time.Time) string {
	if now.Before(l.ExpiresAt) || l.Status == Denied || l.CollectedAt != nil {
		return l.Status
	}
	return Expired
}

// Repo persists device links.
type Repo struct{ d db.DBTX }

// New returns a repository over d.
func New(d db.DBTX) *Repo { return &Repo{d} }

const cols = `id, code, poll_token_hash, device_name, platform, source, from_home_network, status, account_id, household_id, device_id,
	decided_at, collected_at, expires_at, created_at, modified_at`

func scan(s db.Scanner) (*Link, error) {
	var l Link
	var decided, collected sql.NullInt64
	var exp, created, modified int64
	if err := s.Scan(&l.ID, &l.Code, &l.PollTokenHash, &l.DeviceName, &l.Platform, &l.Source, &l.FromHomeNetwork, &l.Status, &l.AccountID, &l.HouseholdID, &l.DeviceID,
		&decided, &collected, &exp, &created, &modified); err != nil {
		return nil, db.Wrap(err)
	}
	l.DecidedAt, l.CollectedAt, l.ExpiresAt, l.CreatedAt = db.FromNullMs(decided), db.FromNullMs(collected), db.FromMs(exp), db.FromMs(created)
	l.ModifiedAt = db.FromMs(modified)
	return &l, nil
}

func (r *Repo) list(q string, args ...any) ([]*Link, error) {
	rows, err := r.d.Query(q, args...)
	return db.Collect(rows, err, scan)
}

// Create inserts a pending link, minting its ID unless set, and fills
// Status and the audit fields; codes and poll tokens are unique.
func (r *Repo) Create(l *Link) error {
	if l.ID.IsZero() {
		l.ID = uid.New()
	}
	now := time.Now().UTC().Truncate(time.Millisecond)
	l.Status, l.CreatedAt, l.ModifiedAt = Pending, now, now
	_, err := r.d.Exec(`INSERT INTO device_link (id, code, poll_token_hash, device_name, platform, source, from_home_network, expires_at, created_at, modified_at)
		VALUES (?,?,?,?,?,?,?,?,?,?)`, l.ID, l.Code, l.PollTokenHash, l.DeviceName, l.Platform, l.Source, l.FromHomeNetwork, db.Ms(l.ExpiresAt), db.Ms(now), db.Ms(now))
	return db.Wrap(err)
}

// Get returns one link or db.ErrNotFound.
func (r *Repo) Get(id uid.ID) (*Link, error) {
	return scan(r.d.QueryRow(`SELECT `+cols+` FROM device_link WHERE id = ?`, id))
}

// Pending returns the link behind a code still pending at now, else
// db.ErrNotFound.
func (r *Repo) Pending(code string, now time.Time) (*Link, error) {
	return scan(r.d.QueryRow(`SELECT `+cols+` FROM device_link WHERE code = ? AND status = 'pending' AND expires_at > ?`, code, db.Ms(now)))
}

// PendingFrom counts the links from source still pending at now, and when
// the first of them expires; source "" counts links from every source.
func (r *Repo) PendingFrom(source string, now time.Time) (int, time.Time, error) {
	var n int
	var first sql.NullInt64
	err := r.d.QueryRow(`SELECT COUNT(*), MIN(expires_at) FROM device_link WHERE (?1 = '' OR source = ?1) AND status = 'pending' AND expires_at > ?2`,
		source, db.Ms(now)).Scan(&n, &first)
	return n, db.FromMs(first.Int64), db.Wrap(err)
}

// PruneUncollected deletes links that expired before cutoff without handing
// a device over; links that signed a device in stay.
func (r *Repo) PruneUncollected(cutoff time.Time) error {
	_, err := r.d.Exec(`DELETE FROM device_link WHERE collected_at IS NULL AND expires_at < ?`, db.Ms(cutoff))
	return db.Wrap(err)
}

// Decide approves or denies the link behind a code only while it is pending
// at now; else db.ErrNotFound, so a code is decided once.
func (r *Repo) Decide(code, status string, accountID, householdID uid.ID, now time.Time) (*Link, error) {
	return scan(r.d.QueryRow(`UPDATE device_link SET status = ?1, account_id = ?2, household_id = ?3, decided_at = ?4, modified_at = ?4
		WHERE code = ?5 AND status = 'pending' AND expires_at > ?4 RETURNING `+cols, status, accountID, householdID, db.Ms(now), code))
}

// Collect records that an approved link handed its device over at now; it
// fails with db.ErrNotFound when already collected or expired, so the token
// goes out once.
func (r *Repo) Collect(id, deviceID uid.ID, now time.Time) error {
	return db.ExecOne(r.d, `UPDATE device_link SET device_id = ?1, collected_at = ?2, modified_at = ?2
		WHERE id = ?3 AND status = 'approved' AND collected_at IS NULL AND expires_at > ?2`, deviceID, db.Ms(now), id)
}

// List pages every link, newest first.
func (r *Repo) List(limit, offset int) ([]*Link, error) {
	return r.list(`SELECT `+cols+` FROM device_link ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`, limit, offset)
}

// ByHousehold pages the links adults of a household decided, newest first.
func (r *Repo) ByHousehold(householdID uid.ID, limit, offset int) ([]*Link, error) {
	return r.list(`SELECT `+cols+` FROM device_link WHERE household_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`, householdID, limit, offset)
}

// Delete removes a link; a device it signed in is untouched.
func (r *Repo) Delete(id uid.ID) error {
	return db.ExecOne(r.d, `DELETE FROM device_link WHERE id = ?`, id)
}

// DeleteInHousehold removes a link only if the household decided it.
func (r *Repo) DeleteInHousehold(id, householdID uid.ID) error {
	return db.ExecOne(r.d, `DELETE FROM device_link WHERE id = ? AND household_id = ?`, id, householdID)
}
