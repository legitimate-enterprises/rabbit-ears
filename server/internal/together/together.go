// Package together holds Watch together: profiles playing one title in
// sync, and their repository.
package together

import (
	"database/sql"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// Together is one Watch together. The shared position is PositionMs as of
// PositionAt, advancing from then while Playing. PositionAt may lie ahead:
// it is when the latest play, pause or seek takes effect on every member.
// Version rises on every change members must follow.
type Together struct {
	ID          uid.ID
	HouseholdID uid.ID
	ItemID      uid.ID
	Playing     bool
	PositionMs  int64
	PositionAt  time.Time
	PausedBy    *uid.ID // the account that paused last
	Version     int
	OpenedAt    time.Time
	StartedAt   *time.Time // the first play
	EndedAt     *time.Time
	EndedBy     *uid.ID // the account that ended it for all
	CreatedAt   time.Time
	ModifiedAt  time.Time
	CreatedBy   *uid.ID // the profile that opened it
	ModifiedBy  *uid.ID // the profile whose action last changed it; nil for the server's own
}

// SharedAt is the shared position at t, which advances only while playing.
func (w *Together) SharedAt(t time.Time) int64 {
	if !w.Playing || t.Before(w.PositionAt) {
		return w.PositionMs
	}
	return w.PositionMs + t.Sub(w.PositionAt).Milliseconds()
}

// Member is a profile in a Watch together on one device; one profile may be
// a member on several. LastSeenAt is the member's latest poll.
type Member struct {
	WatchTogetherID uid.ID
	AccountID       uid.ID
	DeviceID        uid.ID
	JoinedAt        time.Time
	LastSeenAt      time.Time
}

// Repo persists Watch togethers and their members.
type Repo struct{ d db.DBTX }

// New returns a repository over d.
func New(d db.DBTX) *Repo { return &Repo{d} }

const cols = `w.id, w.household_id, w.item_id, w.playing, w.position_ms, w.position_at, w.paused_by, w.version, w.opened_at, w.started_at,
	w.ended_at, w.ended_by, w.created_at, w.modified_at, w.created_by, w.modified_by`

func scan(s db.Scanner) (*Together, error) {
	var w Together
	var started, ended sql.NullInt64
	var at, opened, created, modified int64
	if err := s.Scan(&w.ID, &w.HouseholdID, &w.ItemID, &w.Playing, &w.PositionMs, &at, &w.PausedBy, &w.Version, &opened, &started,
		&ended, &w.EndedBy, &created, &modified, &w.CreatedBy, &w.ModifiedBy); err != nil {
		return nil, db.Wrap(err)
	}
	w.PositionAt, w.OpenedAt, w.StartedAt = db.FromMs(at), db.FromMs(opened), db.FromNullMs(started)
	w.EndedAt, w.CreatedAt, w.ModifiedAt = db.FromNullMs(ended), db.FromMs(created), db.FromMs(modified)
	return &w, nil
}

// Create inserts w with its first member, minting its ID unless set, and fills
// Version and the audit fields, naming the first member as who made it.
func (r *Repo) Create(w *Together, first *Member) error {
	if w.ID.IsZero() {
		w.ID = uid.New()
	}
	return db.InTx(r.d, func(d db.DBTX) error {
		now := time.Now().UTC().Truncate(time.Millisecond)
		w.Version, w.CreatedAt, w.ModifiedAt = 1, now, now
		opener, editor := first.AccountID, first.AccountID
		w.CreatedBy, w.ModifiedBy = &opener, &editor
		_, err := d.Exec(`INSERT INTO watch_together (id, household_id, item_id, playing, position_ms, position_at, paused_by, version,
			opened_at, started_at, ended_at, ended_by, created_at, modified_at, created_by, modified_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			w.ID, w.HouseholdID, w.ItemID, w.Playing, w.PositionMs, db.Ms(w.PositionAt), w.PausedBy, w.Version, db.Ms(w.OpenedAt),
			db.NullMs(w.StartedAt), db.NullMs(w.EndedAt), w.EndedBy, db.Ms(now), db.Ms(now), w.CreatedBy, w.ModifiedBy)
		if err != nil {
			return db.Wrap(err)
		}
		first.WatchTogetherID = w.ID
		return New(d).AddMember(first)
	})
}

// Get returns one Watch together or db.ErrNotFound.
func (r *Repo) Get(id uid.ID) (*Together, error) {
	return scan(r.d.QueryRow(`SELECT `+cols+` FROM watch_together w WHERE w.id = ?`, id))
}

// Open lists the Watch togethers of a household, or of any (nil), that have
// not ended, newest first, on one item or any (nil).
func (r *Repo) Open(householdID, itemID *uid.ID) ([]*Together, error) {
	rows, err := r.d.Query(`SELECT `+cols+` FROM watch_together w WHERE (?1 IS NULL OR w.household_id = ?1) AND w.ended_at IS NULL
		AND (?2 IS NULL OR w.item_id = ?2) ORDER BY w.opened_at DESC, w.id DESC`, householdID, itemID)
	return db.Collect(rows, err, scan)
}

// ForAccount lists the Watch togethers a profile is in that have not ended.
func (r *Repo) ForAccount(accountID uid.ID) ([]*Together, error) {
	rows, err := r.d.Query(`SELECT `+cols+` FROM watch_together w JOIN watch_together_member m ON m.watch_together_id = w.id
		WHERE m.account_id = ? AND w.ended_at IS NULL ORDER BY w.opened_at DESC, w.id DESC`, accountID)
	return db.Collect(rows, err, scan)
}

// ForDevice lists the Watch togethers that have not ended with a member on
// the device.
func (r *Repo) ForDevice(deviceID uid.ID) ([]*Together, error) {
	rows, err := r.d.Query(`SELECT `+cols+` FROM watch_together w JOIN watch_together_member m ON m.watch_together_id = w.id
		WHERE m.device_id = ? AND w.ended_at IS NULL ORDER BY w.opened_at DESC, w.id DESC`, deviceID)
	return db.Collect(rows, err, scan)
}

// Update writes w's play state, version, start and end as given, naming by,
// the profile whose action it is, as who changed it.
func (r *Repo) Update(w *Together, by *uid.ID) error {
	w.ModifiedAt, w.ModifiedBy = time.Now().UTC().Truncate(time.Millisecond), by
	return db.ExecOne(r.d, `UPDATE watch_together SET playing=?, position_ms=?, position_at=?, paused_by=?, version=?, started_at=?, ended_at=?,
		ended_by=?, modified_at=?, modified_by=? WHERE id=?`, w.Playing, w.PositionMs, db.Ms(w.PositionAt), w.PausedBy, w.Version, db.NullMs(w.StartedAt),
		db.NullMs(w.EndedAt), w.EndedBy, db.Ms(w.ModifiedAt), by, w.ID)
}

// AddMember inserts m; a device that is already a member is db.ErrConflict.
func (r *Repo) AddMember(m *Member) error {
	_, err := r.d.Exec(`INSERT INTO watch_together_member (watch_together_id, account_id, device_id, joined_at, last_seen_at)
		VALUES (?,?,?,?,?)`, m.WatchTogetherID, m.AccountID, m.DeviceID, db.Ms(m.JoinedAt), db.Ms(m.LastSeenAt))
	return db.Wrap(err)
}

// RemoveMember deletes the member on a device.
func (r *Repo) RemoveMember(id, deviceID uid.ID) error {
	return db.ExecOne(r.d, `DELETE FROM watch_together_member WHERE watch_together_id = ? AND device_id = ?`, id, deviceID)
}

// Members lists a Watch together's members, the earliest to join first.
func (r *Repo) Members(id uid.ID) ([]*Member, error) {
	rows, err := r.d.Query(`SELECT watch_together_id, account_id, device_id, joined_at, last_seen_at FROM watch_together_member
		WHERE watch_together_id = ? ORDER BY joined_at, rowid`, id)
	return db.Collect(rows, err, func(s db.Scanner) (*Member, error) {
		var m Member
		var joined, seen int64
		if err := s.Scan(&m.WatchTogetherID, &m.AccountID, &m.DeviceID, &joined, &seen); err != nil {
			return nil, db.Wrap(err)
		}
		m.JoinedAt, m.LastSeenAt = db.FromMs(joined), db.FromMs(seen)
		return &m, nil
	})
}

// Touch records a profile's poll at at, on each device they are a member on.
func (r *Repo) Touch(id, accountID uid.ID, at time.Time) error {
	return db.ExecOne(r.d, `UPDATE watch_together_member SET last_seen_at = ? WHERE watch_together_id = ? AND account_id = ?`,
		db.Ms(at), id, accountID)
}
