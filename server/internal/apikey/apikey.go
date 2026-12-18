// Package apikey holds the bearer keys an admin makes for scripts and other
// apps, and their repository.
package apikey

import (
	"database/sql"
	"slices"
	"time"

	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// Prefix starts every key's secret.
const Prefix = "re_"

// Access tiers: Read calls only GET operations that are not admin's, Write
// every operation that is not admin's, Admin every operation, Scoped
// exactly the operations in Key.Operations.
const (
	Read   = "read"
	Write  = "write"
	Admin  = "admin"
	Scoped = "scoped"
)

// Key acts as AccountID, the admin who made it, until it expires or is
// deleted. Only a hash of its secret is stored.
type Key struct {
	ID         uid.ID
	Name       string
	Access     string
	TokenHash  string
	AccountID  uid.ID
	ExpiresAt  *time.Time // nil never expires
	LastUsedAt *time.Time
	CreatedAt  time.Time
	ModifiedAt time.Time
	CreatedBy  *uid.ID
	ModifiedBy *uid.ID
	Operations []string // operationIds a Scoped key may call, sorted; nil otherwise
}

// Expired reports whether the key no longer works at now.
func (k *Key) Expired(now time.Time) bool { return k.ExpiresAt != nil && !now.Before(*k.ExpiresAt) }

// Repo persists keys.
type Repo struct{ d db.DBTX }

// New returns a repository over d.
func New(d db.DBTX) *Repo { return &Repo{d} }

const cols = `id, name, access, token_hash, account_id, expires_at, last_used_at, created_at, modified_at, created_by, modified_by`

func scan(s db.Scanner) (*Key, error) {
	var k Key
	var exp, used sql.NullInt64
	var created, modified int64
	if err := s.Scan(&k.ID, &k.Name, &k.Access, &k.TokenHash, &k.AccountID, &exp, &used, &created, &modified, &k.CreatedBy,
		&k.ModifiedBy); err != nil {
		return nil, db.Wrap(err)
	}
	k.ExpiresAt, k.LastUsedAt, k.CreatedAt, k.ModifiedAt = db.FromNullMs(exp), db.FromNullMs(used), db.FromMs(created), db.FromMs(modified)
	return &k, nil
}

// withOperations loads the operations of every scoped key in keys.
func (r *Repo) withOperations(keys []*Key, err error) ([]*Key, error) {
	if err != nil {
		return nil, err
	}
	for _, k := range keys {
		if k.Access != Scoped {
			continue
		}
		rows, err := r.d.Query(`SELECT operation_id FROM api_key_operation WHERE api_key_id = ? ORDER BY operation_id`, k.ID)
		if k.Operations, err = db.Collect(rows, err, db.Column[string]); err != nil {
			return nil, err
		}
	}
	return keys, nil
}

func (r *Repo) one(k *Key, err error) (*Key, error) {
	if err != nil {
		return nil, err
	}
	if _, err := r.withOperations([]*Key{k}, nil); err != nil {
		return nil, err
	}
	return k, nil
}

func insertOperations(d db.DBTX, id uid.ID, ops []string) error {
	for _, op := range ops {
		if _, err := d.Exec(`INSERT INTO api_key_operation (api_key_id, operation_id) VALUES (?, ?)`, id, op); err != nil {
			return db.Wrap(err)
		}
	}
	return nil
}

// Create inserts k, minting its ID unless set.
func (r *Repo) Create(k *Key, by *uid.ID) error {
	if k.ID.IsZero() {
		k.ID = uid.New()
	}
	now := db.Now()
	k.CreatedAt, k.ModifiedAt, k.CreatedBy, k.ModifiedBy = now, now, by, by
	return db.InTx(r.d, func(d db.DBTX) error {
		if _, err := d.Exec(`INSERT INTO api_key (`+cols+`) VALUES (?,?,?,?,?,?,?,?,?,?,?)`, k.ID, k.Name, k.Access, k.TokenHash,
			k.AccountID, db.NullMs(k.ExpiresAt), db.NullMs(k.LastUsedAt), db.Ms(now), db.Ms(now), by, by); err != nil {
			return db.Wrap(err)
		}
		if k.Access != Scoped {
			return nil
		}
		slices.Sort(k.Operations)
		return insertOperations(d, k.ID, k.Operations)
	})
}

// SetOperations replaces a scoped key's operations.
func (r *Repo) SetOperations(id uid.ID, ops []string, by *uid.ID) error {
	return db.InTx(r.d, func(d db.DBTX) error {
		if err := db.ExecOne(d, `UPDATE api_key SET modified_at = ?, modified_by = ? WHERE id = ?`, db.Ms(time.Now()), by, id); err != nil {
			return err
		}
		if _, err := d.Exec(`DELETE FROM api_key_operation WHERE api_key_id = ?`, id); err != nil {
			return db.Wrap(err)
		}
		return insertOperations(d, id, ops)
	})
}

// Rename replaces a key's name.
func (r *Repo) Rename(id uid.ID, name string, by *uid.ID) error {
	return db.ExecOne(r.d, `UPDATE api_key SET name = ?, modified_at = ?, modified_by = ? WHERE id = ?`, name, db.Ms(time.Now()), by, id)
}

// Get returns one key or db.ErrNotFound.
func (r *Repo) Get(id uid.ID) (*Key, error) {
	return r.one(scan(r.d.QueryRow(`SELECT `+cols+` FROM api_key WHERE id = ?`, id)))
}

// ByTokenHash returns the key of a secret's hash, expired or not, or
// db.ErrNotFound.
func (r *Repo) ByTokenHash(hash string) (*Key, error) {
	return r.one(scan(r.d.QueryRow(`SELECT `+cols+` FROM api_key WHERE token_hash = ?`, hash)))
}

// List returns every key, newest first.
func (r *Repo) List() ([]*Key, error) {
	rows, err := r.d.Query(`SELECT ` + cols + ` FROM api_key ORDER BY created_at DESC, id DESC`)
	return r.withOperations(db.Collect(rows, err, scan))
}

// Rotate replaces a key's secret hash.
func (r *Repo) Rotate(id uid.ID, hash string, by *uid.ID) error {
	return db.ExecOne(r.d, `UPDATE api_key SET token_hash = ?, modified_at = ?, modified_by = ? WHERE id = ?`, hash,
		db.Ms(time.Now()), by, id)
}

// Touch records use at an instant. It leaves modified_at alone.
func (r *Repo) Touch(id uid.ID, at time.Time) error {
	return db.ExecOne(r.d, `UPDATE api_key SET last_used_at = ? WHERE id = ?`, db.Ms(at), id)
}

// Delete removes a key; its secret stops working.
func (r *Repo) Delete(id uid.ID) error {
	return db.ExecOne(r.d, `DELETE FROM api_key WHERE id = ?`, id)
}
