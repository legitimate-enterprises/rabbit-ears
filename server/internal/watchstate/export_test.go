package watchstate

import (
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// Plays is each logged play of the item by the account, in Unix ms, in
// order.
func (r *Repo) Plays(accountID, itemID uid.ID) ([]int64, error) {
	rows, err := r.d.Query(`SELECT played_at FROM play WHERE account_id = ? AND item_id = ? ORDER BY played_at`, accountID, itemID)
	return db.Collect(rows, err, db.Column[int64])
}
