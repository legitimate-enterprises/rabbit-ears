package dbtest_test

import (
	"database/sql"
	"testing"

	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/db/dbtest"
)

func TestOpenGivesEachCallAMigratedDatabaseOfItsOwn(t *testing.T) {
	a, b := dbtest.Open(t), dbtest.Open(t)
	for _, d := range []*sql.DB{a, b} {
		if v, err := db.Version(d); err != nil || v != db.LatestVersion() {
			t.Fatalf("schema version %d, want %d: %v", v, db.LatestVersion(), err)
		}
		var triggers int
		if err := d.QueryRow(`SELECT COUNT(*) FROM sqlite_schema WHERE type = 'trigger' AND name LIKE 'sync\_%' ESCAPE '\'`).Scan(&triggers); err != nil || triggers == 0 {
			t.Fatalf("%d sync triggers: %v", triggers, err)
		}
	}
	if _, err := a.Exec(`INSERT INTO server_info (id, name, created_at, modified_at) VALUES (1, 'A', 0, 0)`); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := b.QueryRow(`SELECT COUNT(*) FROM server_info`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("the other database holds %d server rows: %v", n, err)
	}
}
