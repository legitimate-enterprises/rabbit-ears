package watchstate

import (
	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// Plays is each logged play of the item by the account, in Unix ms, in
// order.
func (r *Repo) Plays(accountID, itemID uid.ID) ([]int64, error) {
	rows, err := r.d.Query(`SELECT played_at FROM play WHERE account_id = ? AND item_id = ? ORDER BY played_at`, accountID, itemID)
	return db.Collect(rows, err, db.Column[int64])
}
