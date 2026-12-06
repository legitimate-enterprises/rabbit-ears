// Package device holds the signed-in device model and its repository.
package device

import (
	"database/sql"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// Device is bound to the signing-in adult and that adult's household. Only a
// hash of its bearer token is stored.
type Device struct {
	ID          uid.ID
	TokenHash   string
	Name        string
	Platform    string
	AccountID   uid.ID
	HouseholdID uid.ID
	ProfileID   *uid.ID // the household profile in use; nil means the adult
	LastSeenAt  *time.Time
	RevokedAt   *time.Time
	CreatedAt   time.Time
	ModifiedAt  time.Time
	Linked      bool       // signed in through a device link, so never admin
	LockedAt    *time.Time // at Who's watching; nil once a profile is unlocked
	Model       string     // as its client last reported it; empty when never reported
	AppVersion  string     // as its client last reported it; empty when never reported
	// DeletedAt marks a device an admin deleted, revoked too, kept so the
	// sessions it played keep it; lists leave it out.
	DeletedAt *time.Time
}

// TV reports whether a platform is a shared screen, not a personal device.
func TV(platform string) bool { return platform == "tvos" || platform == "roku" }

// Repo persists devices.
type Repo struct{ d db.DBTX }

// New returns a repository over d.
func New(d db.DBTX) *Repo { return &Repo{d} }

const cols = `id, token_hash, name, platform, account_id, household_id, profile_id, last_seen_at, revoked_at, created_at, linked, locked_at,
	modified_at, model, app_version, deleted_at`

func scan(s db.Scanner) (*Device, error) {
	var v Device
	var seen, revoked, locked, deleted sql.NullInt64
	var created, modified int64
	var model, version sql.NullString
	if err := s.Scan(&v.ID, &v.TokenHash, &v.Name, &v.Platform, &v.AccountID, &v.HouseholdID, &v.ProfileID, &seen, &revoked, &created, &v.Linked, &locked,
		&modified, &model, &version, &deleted); err != nil {
		return nil, db.Wrap(err)
	}
	v.Model, v.AppVersion = model.String, version.String
	v.LastSeenAt, v.RevokedAt, v.CreatedAt, v.LockedAt = db.FromNullMs(seen), db.FromNullMs(revoked), db.FromMs(created), db.FromNullMs(locked)
	v.ModifiedAt, v.DeletedAt = db.FromMs(modified), db.FromNullMs(deleted)
	return &v, nil
}

// Create inserts v, minting its ID unless set, and fills the audit fields.
func (r *Repo) Create(v *Device) error {
	if v.ID.IsZero() {
		v.ID = uid.New()
	}
	now := time.Now().UTC().Truncate(time.Millisecond)
	v.CreatedAt, v.ModifiedAt = now, now
	_, err := r.d.Exec(`INSERT INTO device (id, token_hash, name, platform, account_id, household_id, last_seen_at, revoked_at, created_at, modified_at,
		linked) VALUES (?,?,?,?,?,?,?,?,?,?,?)`, v.ID, v.TokenHash, v.Name, v.Platform, v.AccountID, v.HouseholdID, db.NullMs(v.LastSeenAt),
		db.NullMs(v.RevokedAt), db.Ms(now), db.Ms(now), v.Linked)
	return db.Wrap(err)
}

// Get returns one device, a deleted one too, or db.ErrNotFound.
func (r *Repo) Get(id uid.ID) (*Device, error) {
	return scan(r.d.QueryRow(`SELECT `+cols+` FROM device WHERE id = ?`, id))
}

// ByTokenHash also returns a revoked device, so the caller can tell revoked
// from unknown.
func (r *Repo) ByTokenHash(hash string) (*Device, error) {
	return scan(r.d.QueryRow(`SELECT `+cols+` FROM device WHERE token_hash = ?`, hash))
}

func (r *Repo) list(q string, args ...any) ([]*Device, error) {
	rows, err := r.d.Query(q, args...)
	return db.Collect(rows, err, scan)
}

// List returns all devices not deleted, most recently seen first.
func (r *Repo) List() ([]*Device, error) {
	return r.list(`SELECT ` + cols + ` FROM device WHERE deleted_at IS NULL ORDER BY COALESCE(last_seen_at, created_at) DESC, id`)
}

// ByAccount lists the devices not deleted that an adult has signed in on.
func (r *Repo) ByAccount(accountID uid.ID) ([]*Device, error) {
	return r.list(`SELECT `+cols+` FROM device WHERE account_id = ? AND deleted_at IS NULL ORDER BY id`, accountID)
}

// Update writes the mutable fields.
func (r *Repo) Update(v *Device) error {
	v.ModifiedAt = time.Now().UTC().Truncate(time.Millisecond)
	return db.ExecOne(r.d, `UPDATE device SET name=?, platform=?, household_id=?, last_seen_at=?, revoked_at=?, modified_at=? WHERE id=?`,
		v.Name, v.Platform, v.HouseholdID, db.NullMs(v.LastSeenAt), db.NullMs(v.RevokedAt), db.Ms(v.ModifiedAt), v.ID)
}

// SetProfile switches the profile a device acts as and unlocks the device.
func (r *Repo) SetProfile(id uid.ID, profileID *uid.ID) error {
	return db.ExecOne(r.d, `UPDATE device SET profile_id = ?, locked_at = NULL, modified_at = ? WHERE id = ?`, profileID, db.Ms(time.Now()), id)
}

// Move puts a device in another household, acting as its adult, unlocked.
func (r *Repo) Move(id, householdID uid.ID) error {
	return db.ExecOne(r.d, `UPDATE device SET household_id = ?, profile_id = NULL, locked_at = NULL, modified_at = ? WHERE id = ?`,
		householdID, db.Ms(time.Now()), id)
}

// Lock holds a device at Who's watching from the given instant until
// SetProfile.
func (r *Repo) Lock(id uid.ID, at time.Time) error {
	return db.ExecOne(r.d, `UPDATE device SET locked_at = ?1, modified_at = ?1 WHERE id = ?2`, db.Ms(at), id)
}

// Reaching lists the signed-in devices of an account and those acting as
// it: every device that deleting the account signs out.
func (r *Repo) Reaching(accountID uid.ID) ([]*Device, error) {
	return r.list(`SELECT `+cols+` FROM device WHERE (account_id = ?1 OR profile_id = ?1) AND revoked_at IS NULL ORDER BY id`, accountID)
}

// InHousehold lists the signed-in devices in a household.
func (r *Repo) InHousehold(householdID uid.ID) ([]*Device, error) {
	return r.list(`SELECT `+cols+` FROM device WHERE household_id = ? AND revoked_at IS NULL ORDER BY id`, householdID)
}

// ReachingIn is Reaching within one household.
func (r *Repo) ReachingIn(accountID, householdID uid.ID) ([]*Device, error) {
	return r.list(`SELECT `+cols+` FROM device WHERE (account_id = ?1 OR profile_id = ?1) AND household_id = ?2 AND revoked_at IS NULL
		ORDER BY id`, accountID, householdID)
}

// Reset sends a device back to Who's watching: it acts as its adult again,
// locked from the given instant.
func (r *Repo) Reset(id uid.ID, at time.Time) error {
	return db.ExecOne(r.d, `UPDATE device SET profile_id = NULL, locked_at = ?1, modified_at = ?1 WHERE id = ?2`, db.Ms(at), id)
}

// Touch records activity and the model and app version the client reports;
// an empty one keeps what is stored. It leaves modified_at alone.
func (r *Repo) Touch(id uid.ID, at time.Time, model, appVersion string) error {
	return db.ExecOne(r.d, `UPDATE device SET last_seen_at = ?, model = COALESCE(?, model), app_version = COALESCE(?, app_version) WHERE id = ?`,
		db.Ms(at), db.NullStr(model), db.NullStr(appVersion), id)
}

// Revoke marks a device revoked at the given instant.
func (r *Repo) Revoke(id uid.ID, at time.Time) error {
	return db.ExecOne(r.d, `UPDATE device SET revoked_at = ?1, modified_at = ?1 WHERE id = ?2`, db.Ms(at), id)
}

// Delete marks a device deleted and revoked and removes what removing its
// row would cascade to, but its sessions, which keep it; deleting it twice
// returns db.ErrNotFound.
func (r *Repo) Delete(id uid.ID) error {
	return db.InTx(r.d, func(d db.DBTX) error {
		now := db.Ms(time.Now())
		if err := db.ExecOne(d, `UPDATE device SET deleted_at = ?1, revoked_at = COALESCE(revoked_at, ?1), modified_at = ?1 WHERE id = ?2 AND deleted_at IS NULL`,
			now, id); err != nil {
			return err
		}
		for _, q := range []string{`DELETE FROM download WHERE device_id = ?`, `DELETE FROM sync_action WHERE device_id = ?`,
			`DELETE FROM watch_together_member WHERE device_id = ?`, `UPDATE device_link SET device_id = NULL WHERE device_id = ?`,
			`UPDATE client_log_entry SET device_id = NULL WHERE device_id = ?`} {
			if _, err := d.Exec(q, id); err != nil {
				return db.Wrap(err)
			}
		}
		return nil
	})
}
