package db_test

import (
	"testing"

	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/uid"
)

func TestRebuildKeepsKeyAccounts(t *testing.T) {
	d := open(t)
	if err := db.MigrateTo(d, 39); err != nil {
		t.Fatal(err)
	}
	ann, key := uid.N(1), uid.N(2)
	exec(t, d, `INSERT INTO account (id, kind, name, created_at, modified_at) VALUES (?, 'adult', 'Ann', 0, 0)`, ann)
	exec(t, d, `INSERT INTO api_key (id, name, access, token_hash, account_id, expires_at, last_used_at, created_at, modified_at, created_by, modified_by)
		VALUES (?, 'Script', 'write', 'hash', ?, 900, 800, 100, 200, ?, ?)`, key, ann, ann, ann)
	if err := db.Migrate(d); err != nil {
		t.Fatal(err)
	}
	var got string
	if err := d.QueryRow(`SELECT name || '|' || access || '|' || token_hash || '|' || lower(hex(account_id)) || '|' || expires_at || '|' ||
		last_used_at || '|' || created_at || '|' || modified_at || '|' || lower(hex(created_by)) || '|' || lower(hex(modified_by))
		FROM api_key WHERE id = ?`, key).Scan(&got); err != nil {
		t.Fatal(err)
	}
	if want := "Script|write|hash|" + h(ann) + "|900|800|100|200|" + h(ann) + "|" + h(ann); got != want {
		t.Fatalf("got %s want %s", got, want)
	}
	exec(t, d, `INSERT INTO api_key (id, name, access, token_hash, account_id, created_at, modified_at) VALUES (?, 'S', 'scoped', 'h2', ?, 0, 0)`, uid.N(3), ann)
	exec(t, d, `DELETE FROM account WHERE id = ?`, ann)
	var n int
	if err := d.QueryRow(`SELECT COUNT(*) FROM api_key`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("keys outlived their account: %d %v", n, err)
	}
}
