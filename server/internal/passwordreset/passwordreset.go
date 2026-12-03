// Package passwordreset holds the password resets mailed to adults who
// forgot theirs, and its repository.
package passwordreset

import (
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// Reset lets the holder of its token set an adult's password once, until it
// expires. Only the token's hash is stored.
type Reset struct {
	ID         uid.ID
	TokenHash  string
	AccountID  uid.ID
	ExpiresAt  time.Time
	CreatedAt  time.Time
	ModifiedAt time.Time
}

// Repo persists resets.
type Repo struct{ d db.DBTX }

// New returns a repository over d.
func New(d db.DBTX) *Repo { return &Repo{d} }

const cols = `id, token_hash, account_id, expires_at, created_at, modified_at`

func scan(s db.Scanner) (*Reset, error) {
	var x Reset
	var exp, created, modified int64
	if err := s.Scan(&x.ID, &x.TokenHash, &x.AccountID, &exp, &created, &modified); err != nil {
		return nil, db.Wrap(err)
	}
	x.ExpiresAt, x.CreatedAt, x.ModifiedAt = db.FromMs(exp), db.FromMs(created), db.FromMs(modified)
	return &x, nil
}

// Replace stores x, minting its ID, in place of every other reset of its
// account, so only the newest can be redeemed.
func (r *Repo) Replace(x *Reset) error {
	x.ID = uid.New()
	now := time.Now().UTC().Truncate(time.Millisecond)
	x.CreatedAt, x.ModifiedAt = now, now
	return db.InTx(r.d, func(d db.DBTX) error {
		if _, err := d.Exec(`DELETE FROM password_reset WHERE account_id = ?`, x.AccountID); err != nil {
			return db.Wrap(err)
		}
		_, err := d.Exec(`INSERT INTO password_reset (`+cols+`) VALUES (?,?,?,?,?,?)`, x.ID, x.TokenHash, x.AccountID, db.Ms(x.ExpiresAt),
			db.Ms(now), db.Ms(now))
		return db.Wrap(err)
	})
}

// Find returns the reset of a token hash that has not expired at now, else
// db.ErrNotFound.
func (r *Repo) Find(tokenHash string, now time.Time) (*Reset, error) {
	return scan(r.d.QueryRow(`SELECT `+cols+` FROM password_reset WHERE token_hash = ? AND expires_at > ?`, tokenHash, db.Ms(now)))
}

// Redeem deletes and returns the reset of a token hash if, and only if, it
// has not expired at now, so two concurrent redeems cannot both succeed;
// else db.ErrNotFound.
func (r *Repo) Redeem(tokenHash string, now time.Time) (*Reset, error) {
	return scan(r.d.QueryRow(`DELETE FROM password_reset WHERE token_hash = ? AND expires_at > ? RETURNING `+cols, tokenHash, db.Ms(now)))
}

// Expire deletes the resets that expired by now.
func (r *Repo) Expire(now time.Time) (int64, error) {
	res, err := r.d.Exec(`DELETE FROM password_reset WHERE expires_at <= ?`, db.Ms(now))
	if err != nil {
		return 0, db.Wrap(err)
	}
	return res.RowsAffected()
}
