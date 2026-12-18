// Package webhook holds the URLs the server POSTs live events to, and
// their repository.
package webhook

import (
	"database/sql"
	"time"

	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// Webhook receives each event of Kinds while Enabled. The last attempt's
// outcome is kept for the admin: LastStatus is 0 when nothing answered.
type Webhook struct {
	ID            uid.ID
	Name          string
	URL           string
	Secret        string
	Enabled       bool
	Kinds         []string
	LastAttemptAt *time.Time
	LastStatus    *int
	LastError     string
	CreatedAt     time.Time
	ModifiedAt    time.Time
	CreatedBy     *uid.ID
	ModifiedBy    *uid.ID
}

// Repo persists webhooks.
type Repo struct{ d db.DBTX }

// New returns a repository over d.
func New(d db.DBTX) *Repo { return &Repo{d} }

const cols = `id, name, url, secret, enabled, last_attempt_at, last_status, last_error, created_at, modified_at, created_by, modified_by`

func scan(s db.Scanner) (*Webhook, error) {
	var w Webhook
	var at, status sql.NullInt64
	var created, modified int64
	if err := s.Scan(&w.ID, &w.Name, &w.URL, &w.Secret, &w.Enabled, &at, &status, &w.LastError, &created, &modified, &w.CreatedBy,
		&w.ModifiedBy); err != nil {
		return nil, db.Wrap(err)
	}
	w.LastAttemptAt, w.LastStatus, w.CreatedAt, w.ModifiedAt = db.FromNullMs(at), db.FromNullInt(status), db.FromMs(created), db.FromMs(modified)
	return &w, nil
}

// load fills in each webhook's kinds, sorted.
func (r *Repo) load(ws []*Webhook, err error) ([]*Webhook, error) {
	if err != nil {
		return nil, err
	}
	for _, w := range ws {
		rows, err := r.d.Query(`SELECT kind FROM webhook_kind WHERE webhook_id = ? ORDER BY kind`, w.ID)
		if w.Kinds, err = db.Collect(rows, err, db.Column[string]); err != nil {
			return nil, err
		}
	}
	return ws, nil
}

func (r *Repo) setKinds(d db.DBTX, id uid.ID, kinds []string) error {
	if _, err := d.Exec(`DELETE FROM webhook_kind WHERE webhook_id = ?`, id); err != nil {
		return db.Wrap(err)
	}
	for _, k := range kinds {
		if _, err := d.Exec(`INSERT OR IGNORE INTO webhook_kind (webhook_id, kind) VALUES (?, ?)`, id, k); err != nil {
			return db.Wrap(err)
		}
	}
	return nil
}

// Create inserts w, minting its ID unless set; CreatedBy and ModifiedBy
// are taken from w.
func (r *Repo) Create(w *Webhook) error {
	if w.ID.IsZero() {
		w.ID = uid.New()
	}
	now := db.Now()
	w.CreatedAt, w.ModifiedAt, w.ModifiedBy = now, now, w.CreatedBy
	return db.InTx(r.d, func(d db.DBTX) error {
		if _, err := d.Exec(`INSERT INTO webhook (`+cols+`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, w.ID, w.Name, w.URL, w.Secret, w.Enabled,
			db.NullMs(w.LastAttemptAt), nil, w.LastError, db.Ms(now), db.Ms(now), w.CreatedBy, w.ModifiedBy); err != nil {
			return db.Wrap(err)
		}
		return r.setKinds(d, w.ID, w.Kinds)
	})
}

// Get returns one webhook or db.ErrNotFound.
func (r *Repo) Get(id uid.ID) (*Webhook, error) {
	w, err := scan(r.d.QueryRow(`SELECT `+cols+` FROM webhook WHERE id = ?`, id))
	if err != nil {
		return nil, err
	}
	ws, err := r.load([]*Webhook{w}, nil)
	if err != nil {
		return nil, err
	}
	return ws[0], nil
}

// List pages webhooks, newest first, and counts them all.
func (r *Repo) List(limit, offset int) ([]*Webhook, int, error) {
	rows, err := r.d.Query(`SELECT `+cols+` FROM webhook ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`, db.Limit(limit), offset)
	ws, err := r.load(db.Collect(rows, err, scan))
	if err != nil {
		return nil, 0, err
	}
	var total int
	return ws, total, db.Wrap(r.d.QueryRow(`SELECT count(*) FROM webhook`).Scan(&total))
}

// Enabled returns every enabled webhook.
func (r *Repo) Enabled() ([]*Webhook, error) {
	rows, err := r.d.Query(`SELECT ` + cols + ` FROM webhook WHERE enabled ORDER BY created_at, id`)
	return r.load(db.Collect(rows, err, scan))
}

// Update replaces w's name, URL, enabled flag and kinds; ModifiedBy is
// taken from w.
func (r *Repo) Update(w *Webhook) error {
	return db.InTx(r.d, func(d db.DBTX) error {
		if err := db.ExecOne(d, `UPDATE webhook SET name = ?, url = ?, enabled = ?, modified_at = ?, modified_by = ? WHERE id = ?`, w.Name, w.URL,
			w.Enabled, db.Ms(time.Now()), w.ModifiedBy, w.ID); err != nil {
			return err
		}
		return r.setKinds(d, w.ID, w.Kinds)
	})
}

// Enable turns a webhook on and leaves the rest of it as it is.
func (r *Repo) Enable(id uid.ID, by *uid.ID) error {
	return db.ExecOne(r.d, `UPDATE webhook SET enabled = 1, modified_at = ?, modified_by = ? WHERE id = ?`, db.Ms(time.Now()), by, id)
}

// SetSecret replaces a webhook's secret.
func (r *Repo) SetSecret(id uid.ID, secret string, by *uid.ID) error {
	return db.ExecOne(r.d, `UPDATE webhook SET secret = ?, modified_at = ?, modified_by = ? WHERE id = ?`, secret, db.Ms(time.Now()), by, id)
}

// Delete removes a webhook and its kinds.
func (r *Repo) Delete(id uid.ID) error {
	return db.ExecOne(r.d, `DELETE FROM webhook WHERE id = ?`, id)
}

// Record keeps a delivery attempt's outcome. It leaves modified_at alone.
func (r *Repo) Record(id uid.ID, at time.Time, status int, errText string) error {
	return db.ExecOne(r.d, `UPDATE webhook SET last_attempt_at = ?, last_status = ?, last_error = ? WHERE id = ?`, db.Ms(at), status, errText, id)
}

// RecordError keeps a failure that was no delivery attempt, such as a
// dropped event. It leaves the attempt's time and status alone.
func (r *Repo) RecordError(id uid.ID, errText string) error {
	return db.ExecOne(r.d, `UPDATE webhook SET last_error = ? WHERE id = ?`, errText, id)
}
