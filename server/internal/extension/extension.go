package extension

import (
	"time"

	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// Extension is a registered extension. Its API key and webhook are made and
// changed with it alone.
type Extension struct {
	ID          uid.ID
	Slug        string
	Name        string
	Version     string
	BaseURL     string
	ServerURL   string
	ProxySecret string
	Entry       string // empty when it has no admin page
	Nav         []Nav
	APIKeyID    uid.ID
	WebhookID   uid.ID
	CreatedAt   time.Time
	ModifiedAt  time.Time
	CreatedBy   *uid.ID
	ModifiedBy  *uid.ID
}

// Repo persists extensions.
type Repo struct{ d db.DBTX }

// New returns a repository over d.
func New(d db.DBTX) *Repo { return &Repo{d} }

const cols = `id, slug, name, version, base_url, server_url, proxy_secret, entry, api_key_id, webhook_id, created_at, modified_at, created_by, modified_by`

func scan(s db.Scanner) (*Extension, error) {
	var e Extension
	var created, modified int64
	if err := s.Scan(&e.ID, &e.Slug, &e.Name, &e.Version, &e.BaseURL, &e.ServerURL, &e.ProxySecret, &e.Entry, &e.APIKeyID, &e.WebhookID, &created,
		&modified, &e.CreatedBy, &e.ModifiedBy); err != nil {
		return nil, db.Wrap(err)
	}
	e.CreatedAt, e.ModifiedAt = db.FromMs(created), db.FromMs(modified)
	return &e, nil
}

// load fills in each extension's sidebar entries.
func (r *Repo) load(es []*Extension, err error) ([]*Extension, error) {
	if err != nil {
		return nil, err
	}
	for _, e := range es {
		rows, err := r.d.Query(`SELECT title, path FROM extension_nav WHERE extension_id = ? ORDER BY position`, e.ID)
		if e.Nav, err = db.Collect(rows, err, func(s db.Scanner) (Nav, error) {
			var n Nav
			return n, db.Wrap(s.Scan(&n.Title, &n.Path))
		}); err != nil {
			return nil, err
		}
	}
	return es, nil
}

func (r *Repo) one(e *Extension, err error) (*Extension, error) {
	if err != nil {
		return nil, err
	}
	es, err := r.load([]*Extension{e}, nil)
	if err != nil {
		return nil, err
	}
	return es[0], nil
}

func (r *Repo) setNav(d db.DBTX, id uid.ID, nav []Nav) error {
	if _, err := d.Exec(`DELETE FROM extension_nav WHERE extension_id = ?`, id); err != nil {
		return db.Wrap(err)
	}
	for i, n := range nav {
		if _, err := d.Exec(`INSERT INTO extension_nav (extension_id, position, title, path) VALUES (?, ?, ?, ?)`, id, i, n.Title, n.Path); err != nil {
			return db.Wrap(err)
		}
	}
	return nil
}

// Create inserts e, minting its ID unless set; CreatedBy is taken from e.
// A slug already in use is db.ErrConflict.
func (r *Repo) Create(e *Extension) error {
	if e.ID.IsZero() {
		e.ID = uid.New()
	}
	now := db.Now()
	e.CreatedAt, e.ModifiedAt, e.ModifiedBy = now, now, e.CreatedBy
	return db.InTx(r.d, func(d db.DBTX) error {
		if _, err := d.Exec(`INSERT INTO extension (`+cols+`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, e.ID, e.Slug, e.Name, e.Version, e.BaseURL,
			e.ServerURL, e.ProxySecret, e.Entry, e.APIKeyID, e.WebhookID, db.Ms(now), db.Ms(now), e.CreatedBy, e.ModifiedBy); err != nil {
			return db.Wrap(err)
		}
		return r.setNav(d, e.ID, e.Nav)
	})
}

// Get returns one extension or db.ErrNotFound.
func (r *Repo) Get(id uid.ID) (*Extension, error) {
	return r.one(scan(r.d.QueryRow(`SELECT `+cols+` FROM extension WHERE id = ?`, id)))
}

// BySlug returns the extension with a slug or db.ErrNotFound.
func (r *Repo) BySlug(slug string) (*Extension, error) {
	return r.one(scan(r.d.QueryRow(`SELECT `+cols+` FROM extension WHERE slug = ?`, slug)))
}

// ByAPIKey returns the extension that owns the API key id, or
// db.ErrNotFound.
func (r *Repo) ByAPIKey(id uid.ID) (*Extension, error) {
	return r.one(scan(r.d.QueryRow(`SELECT `+cols+` FROM extension WHERE api_key_id = ?`, id)))
}

// ByWebhook returns the extension that owns the webhook id, or
// db.ErrNotFound.
func (r *Repo) ByWebhook(id uid.ID) (*Extension, error) {
	return r.one(scan(r.d.QueryRow(`SELECT `+cols+` FROM extension WHERE webhook_id = ?`, id)))
}

// ActingAs lists the extensions whose API key acts as one of accounts, by
// slug.
func (r *Repo) ActingAs(accounts []uid.ID) ([]*Extension, error) {
	if len(accounts) == 0 {
		return nil, nil
	}
	in, args := db.In(accounts)
	rows, err := r.d.Query(`SELECT `+cols+` FROM extension WHERE api_key_id IN (SELECT id FROM api_key WHERE account_id IN `+in+`) ORDER BY slug`, args...) //nolint:gosec // placeholders only
	return r.load(db.Collect(rows, err, scan))
}

// List returns every extension, by slug.
func (r *Repo) List() ([]*Extension, error) {
	rows, err := r.d.Query(`SELECT ` + cols + ` FROM extension ORDER BY slug`)
	return r.load(db.Collect(rows, err, scan))
}

// Update replaces e's name, version, entry and sidebar entries; ModifiedBy
// is taken from e.
func (r *Repo) Update(e *Extension) error {
	return db.InTx(r.d, func(d db.DBTX) error {
		if err := db.ExecOne(d, `UPDATE extension SET name = ?, version = ?, entry = ?, modified_at = ?, modified_by = ? WHERE id = ?`, e.Name,
			e.Version, e.Entry, db.Ms(time.Now()), e.ModifiedBy, e.ID); err != nil {
			return err
		}
		return r.setNav(d, e.ID, e.Nav)
	})
}

// Delete removes an extension and its sidebar entries.
func (r *Repo) Delete(id uid.ID) error {
	return db.ExecOne(r.d, `DELETE FROM extension WHERE id = ?`, id)
}
