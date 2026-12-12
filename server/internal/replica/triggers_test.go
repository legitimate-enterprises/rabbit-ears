package replica_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/dbtest"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/device"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/edition"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/replica"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// seeded is a migrated database with household 1 of adult 1 and kid 2,
// device 1, and movies 1 and 2.
func seeded(t *testing.T) *sql.DB {
	t.Helper()
	d := dbtest.Open(t)
	for _, q := range []string{
		`INSERT INTO account (id, kind, email, name, password_hash, created_at, modified_at) VALUES (uid(1), 'adult', 'a@example.test', 'A', 'x', 0, 0)`,
		`INSERT INTO household (id, name, adult_id, created_at, modified_at) VALUES (uid(1), 'H', uid(1), 0, 0)`,
		`INSERT INTO household_member (household_id, account_id, created_at) VALUES (uid(1), uid(1), 0)`,
		`INSERT INTO account (id, kind, name, household_id, created_at, modified_at) VALUES (uid(2), 'kid', 'K', uid(1), 0, 0)`,
		`INSERT INTO device (id, token_hash, name, platform, account_id, household_id, created_at, modified_at)
			VALUES (uid(1), 't', 'D', 'ios', uid(1), uid(1), 0, 0)`,
		`INSERT INTO library (id, name, kind, created_at, modified_at) VALUES (uid(1), 'L', 'movies', 0, 0)`,
		`INSERT INTO item (id, library_id, kind, parsed_title, path, added_at, created_at, modified_at) VALUES
			(uid(1), uid(1), 'movie', 'M', '/m/1', 0, 0, 0), (uid(2), uid(1), 'movie', 'N', '/m/2', 0, 0, 0)`,
	} {
		mustExec(t, d, q)
	}
	return d
}

func clock(t *testing.T, d db.DBTX) (version, scope int64) {
	t.Helper()
	if err := d.QueryRow(`SELECT version, scope_version FROM sync_clock`).Scan(&version, &scope); err != nil {
		t.Fatal(err)
	}
	return version, scope
}

func stamp(t *testing.T, d db.DBTX, q string, args ...any) int64 {
	t.Helper()
	var v int64
	if err := d.QueryRow(q, args...).Scan(&v); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
	return v
}

// tombstone is the version of the tombstone of tbl's key k, 0 for none. An
// id part is its bytes, as the triggers write it.
func tombstone(t *testing.T, d db.DBTX, tbl string, k ...any) int64 {
	t.Helper()
	k = append(k, 0, 0)
	var v int64
	err := d.QueryRow(`SELECT version FROM sync_tombstone WHERE tbl = ? AND k1 = ? AND k2 = ? AND k3 = ?`, tbl, k[0], k[1], k[2]).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return 0
	}
	if err != nil {
		t.Fatal(err)
	}
	return v
}

const watchStamp = `SELECT sync_version FROM watch_state WHERE account_id = ? AND item_id = ?`

func TestAutocommitWriteIsStamped(t *testing.T) {
	d := seeded(t)
	before, _ := clock(t, d)
	mustExec(t, d, `INSERT INTO watch_state (account_id, item_id, position_ms, changed_at) VALUES (uid(2), uid(1), 5, 0)`)
	after, _ := clock(t, d)
	if got := stamp(t, d, watchStamp, uid.N(2), uid.N(1)); got <= before || got != after {
		t.Errorf("stamped %d, clock %d then %d", got, before, after)
	}
}

// A reader that saw the clock at v must find every later change above v,
// whichever connection makes it.
func TestWriteOnAnotherConnectionIsAboveTheObservedClock(t *testing.T) {
	d := seeded(t)
	ctx := context.Background()
	c1, err := d.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c1.Close() }()
	c2, err := d.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c2.Close() }()
	if _, err := c1.ExecContext(ctx, `INSERT INTO watch_state (account_id, item_id, changed_at) VALUES (uid(2), uid(1), 0)`); err != nil {
		t.Fatal(err)
	}
	var seen int64
	if err := c1.QueryRowContext(ctx, `SELECT version FROM sync_clock`).Scan(&seen); err != nil {
		t.Fatal(err)
	}
	if _, err := c2.ExecContext(ctx, `INSERT INTO watch_state (account_id, item_id, changed_at) VALUES (uid(2), uid(2), 0)`); err != nil {
		t.Fatal(err)
	}
	if got := stamp(t, d, watchStamp, uid.N(2), uid.N(2)); got <= seen {
		t.Errorf("stamped %d, at or below the clock %d seen before it", got, seen)
	}
}

func TestWriteAfterRollbackIsAboveTheObservedClock(t *testing.T) {
	d := seeded(t)
	seen, _ := clock(t, d)
	tx, err := d.Begin()
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, tx, `INSERT INTO watch_state (account_id, item_id, changed_at) VALUES (uid(2), uid(1), 0)`)
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	mustExec(t, d, `INSERT INTO watch_state (account_id, item_id, changed_at) VALUES (uid(2), uid(2), 0)`)
	if got := stamp(t, d, watchStamp, uid.N(2), uid.N(2)); got <= seen {
		t.Errorf("stamped %d, at or below %d", got, seen)
	}
}

func TestRewritingTheSameValuesMovesNothing(t *testing.T) {
	d := seeded(t)
	mustExec(t, d, `INSERT INTO watch_state (account_id, item_id, position_ms, changed_at) VALUES (uid(2), uid(1), 5, 0)`)
	before, _ := clock(t, d)
	mustExec(t, d, `UPDATE watch_state SET position_ms = 5, changed_at = 0 WHERE account_id = uid(2)`)
	// A rescan writes every file-derived field and a new modified_at.
	items := item.New(d)
	it, err := items.Get(uid.N(1))
	if err != nil {
		t.Fatal(err)
	}
	if err := items.Update(it); err != nil {
		t.Fatal(err)
	}
	if after, _ := clock(t, d); after != before {
		t.Errorf("clock moved from %d to %d", before, after)
	}
	mustExec(t, d, `UPDATE watch_state SET position_ms = 6 WHERE account_id = uid(2)`)
	if after, _ := clock(t, d); after != before+1 {
		t.Errorf("one changed row moved the clock from %d to %d", before, after)
	}
}

func TestUnsyncedColumnsDoNotMoveTheClock(t *testing.T) {
	d := seeded(t)
	before, _ := clock(t, d)
	if err := device.New(d).Touch(uid.N(1), time.Now(), "Model", "1.0"); err != nil {
		t.Fatal(err)
	}
	if _, err := account.New(d).RecordPINFailure(uid.N(1), 5, time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := account.New(d).ClearPINFailures(uid.N(1)); err != nil {
		t.Fatal(err)
	}
	if after, _ := clock(t, d); after != before {
		t.Errorf("clock moved from %d to %d", before, after)
	}
}

// A NOCASE column compares case-blind; a rename that changes only case is
// still a change a client must see.
func TestCaseOnlyChangeMovesTheClock(t *testing.T) {
	d := seeded(t)
	mustExec(t, d, `INSERT INTO genre (id, name, created_at, modified_at) VALUES (uid(1), 'Drama', 0, 0)`)
	before, _ := clock(t, d)
	mustExec(t, d, `UPDATE genre SET name = 'drama' WHERE id = uid(1)`)
	if got := stamp(t, d, `SELECT sync_version FROM genre WHERE id = uid(1)`); got <= before {
		t.Errorf("stamped %d, clock was %d", got, before)
	}
}

func TestCascadeDeleteTombstonesChildren(t *testing.T) {
	d := seeded(t)
	mustExec(t, d, `INSERT INTO watch_state (account_id, item_id, changed_at) VALUES (uid(2), uid(1), 0)`)
	mustExec(t, d, `INSERT INTO account_allow (account_id, item_id) VALUES (uid(2), uid(1))`)
	before, _ := clock(t, d)
	mustExec(t, d, `DELETE FROM item WHERE id = uid(1)`)
	for _, k := range []struct {
		tbl string
		key []any
	}{{"item", []any{uid.N(1)}}, {"watch_state", []any{uid.N(2), uid.N(1)}}, {"account_allow", []any{uid.N(2), uid.N(1)}}} {
		if got := tombstone(t, d, k.tbl, k.key...); got <= before {
			t.Errorf("%s %v tombstone at %d, clock was %d", k.tbl, k.key, got, before)
		}
	}
}

// Fold moves a title's rows to the title it merges into by rewriting their
// keys; the client must drop the rows under the old key.
func TestFoldTombstonesTheOldKey(t *testing.T) {
	d := seeded(t)
	mustExec(t, d, `INSERT INTO watch_state (account_id, item_id, position_ms, changed_at) VALUES (uid(2), uid(1), 9, 0)`)
	before, _ := clock(t, d)
	if err := edition.New(d).Fold(uid.N(2), uid.N(1)); err != nil {
		t.Fatal(err)
	}
	if got := tombstone(t, d, "watch_state", uid.N(2), uid.N(1)); got <= before {
		t.Errorf("old key tombstone at %d, clock was %d", got, before)
	}
	if got := stamp(t, d, watchStamp, uid.N(2), uid.N(2)); got <= before {
		t.Errorf("moved row stamped %d, clock was %d", got, before)
	}
	if got := tombstone(t, d, "watch_state", uid.N(2), uid.N(2)); got != 0 {
		t.Errorf("new key tombstoned at %d", got)
	}
}

func TestReinsertClearsTheTombstone(t *testing.T) {
	d := seeded(t)
	mustExec(t, d, `INSERT INTO account_allow (account_id, item_id) VALUES (uid(2), uid(1))`)
	mustExec(t, d, `DELETE FROM account_allow`)
	if tombstone(t, d, "account_allow", uid.N(2), uid.N(1)) == 0 {
		t.Fatal("no tombstone")
	}
	mustExec(t, d, `INSERT INTO account_allow (account_id, item_id) VALUES (uid(2), uid(1))`)
	if got := tombstone(t, d, "account_allow", uid.N(2), uid.N(1)); got != 0 {
		t.Errorf("tombstone at %d survived the insert", got)
	}
	mustExec(t, d, `DELETE FROM account_allow`)
	if tombstone(t, d, "account_allow", uid.N(2), uid.N(1)) == 0 {
		t.Fatal("no tombstone after the second delete")
	}
}

// A change of which rows a household holds reaches it as a diff; only a
// device moving, and an occasion's dates or activity, move a scope version:
// the device's new household's own, or the server's.
func TestScopeDefiningChangesMoveScopeVersion(t *testing.T) {
	d := seeded(t)
	mustExec(t, d, `INSERT INTO account (id, kind, email, name, password_hash, created_at, modified_at) VALUES (uid(3), 'adult', 'b@example.test', 'B', 'x', 0, 0)`)
	mustExec(t, d, `INSERT INTO household (id, name, adult_id, created_at, modified_at) VALUES (uid(2), 'G', uid(3), 0, 0)`)
	mustExec(t, d, `INSERT INTO playlist (id, account_id, name, kind, created_at, modified_at) VALUES (uid(1), uid(1), 'P', 'movies', 0, 0)`)
	mustExec(t, d, `INSERT INTO station (id, account_id, playlist_id, name, visibility, created_at, modified_at) VALUES (uid(1), uid(1), uid(1), 'S', 'private', 0, 0)`)
	mustExec(t, d, `INSERT INTO collection (id, tmdb_id, name, created_at, modified_at) VALUES (uid(1), 1, 'C', 0, 0)`)
	for _, c := range []struct {
		write         string
		synced, scope bool
		household     int
	}{
		{`INSERT INTO watch_state (account_id, item_id, changed_at) VALUES (uid(2), uid(1), 0)`, true, false, 0},
		{`UPDATE account SET name = 'Kid' WHERE id = uid(2)`, true, false, 0},
		// Who a profile sees: account_visible's rows and tombstones.
		{`INSERT INTO account (id, kind, name, household_id, created_at, modified_at) VALUES (uid(4), 'kid', 'L', uid(1), 0, 0)`, true, false, 0},
		{`UPDATE account SET revoked_at = 1 WHERE id = uid(4)`, true, false, 0},
		{`DELETE FROM account WHERE id = uid(4)`, true, false, 0},
		{`INSERT INTO account (id, kind, email, name, household_id, created_at, modified_at) VALUES (uid(5), 'adult', 'c@example.test', 'C', uid(1), 0, 0)`, true, false, 0},
		{`UPDATE account SET password_hash = 'x' WHERE id = uid(5)`, true, false, 0},
		{`UPDATE account SET password_hash = 'y' WHERE id = uid(5)`, true, false, 0},
		{`UPDATE account SET kind = 'adult' WHERE id = uid(2)`, true, false, 0},
		{`INSERT INTO friendship (a_id, b_id, created_at) VALUES (uid(1), uid(3), 0)`, true, false, 0},
		{`DELETE FROM friendship`, true, false, 0},
		{`INSERT INTO friend_request (id, from_id, email, expires_at, created_at, modified_at) VALUES (uid(1), uid(3), 'a@example.test', 9, 0, 0)`, true, false, 0},
		{`DELETE FROM friend_request`, true, false, 0},
		{`UPDATE station SET name = 'T' WHERE id = uid(1)`, true, false, 0},
		{`INSERT INTO household_member (household_id, account_id, created_at) VALUES (uid(2), uid(1), 0)`, true, false, 0},
		{`DELETE FROM household_member WHERE household_id = uid(2)`, true, false, 0},
		{`INSERT INTO playlist_share (playlist_id, account_id, access, created_at) VALUES (uid(1), uid(3), 'read', 0)`, true, false, 0},
		{`UPDATE playlist_share SET access = 'write'`, true, false, 0},
		{`INSERT INTO playlist_entry (id, playlist_id, collection_id, rank, added_at, created_at, modified_at)
			VALUES (uid(2), uid(1), uid(1), 'a0', 0, 0, 0)`, true, false, 0},
		{`UPDATE playlist_entry SET rank = 'a1' WHERE id = uid(2)`, true, false, 0},
		{`INSERT INTO playlist_entry (id, playlist_id, item_id, rank, added_at, created_at, modified_at)
			VALUES (uid(3), uid(1), uid(1), 'a2', 0, 0, 0)`, true, false, 0},
		{`UPDATE playlist_entry SET collection_id = NULL, item_id = uid(2) WHERE id = uid(2)`, true, false, 0},
		{`UPDATE station SET visibility = 'server' WHERE id = uid(1)`, true, false, 0},
		{`UPDATE account SET household_id = uid(2) WHERE id = uid(2)`, true, false, 0},
		{`UPDATE device SET household_id = uid(2) WHERE id = uid(1)`, true, false, 2},
		{`UPDATE device SET name = 'E' WHERE id = uid(1)`, false, false, 0},
		{`UPDATE occasion SET active = 0 WHERE name = 'Easter'`, true, true, 0},
		{`UPDATE occasion SET name = 'Eggs' WHERE name = 'Easter'`, true, false, 0},
		{`INSERT INTO occasion_date (occasion_id, at) SELECT id, 86400000 FROM occasion WHERE name = 'Eggs'`, true, true, 0},
		{`UPDATE occasion_date SET at = 2 * 86400000 WHERE at = 86400000`, true, true, 0},
		{`DELETE FROM occasion_date WHERE at = 2 * 86400000`, true, true, 0},
	} {
		v0, s0 := clock(t, d)
		h0 := map[int]int64{1: scopeVersion(t, d, 1), 2: scopeVersion(t, d, 2)}
		mustExec(t, d, c.write)
		v1, s1 := clock(t, d)
		for h, was := range h0 {
			if now := scopeVersion(t, d, h); (now != was) != (h == c.household) || now != was && (now <= v0 || now > v1) {
				t.Errorf("%s: household %d's scope version %d to %d, clock %d", c.write, h, was, now, v1)
			}
		}
		if moved := v1 != v0; moved != c.synced {
			t.Errorf("%s: clock %d to %d", c.write, v0, v1)
		}
		// The scope version is one of the write's own versions.
		if moved := s1 != s0; moved != c.scope || moved && (s1 <= v0 || s1 > v1) {
			t.Errorf("%s: scope version %d to %d, clock %d", c.write, s0, s1, v1)
		}
	}
}

// The triggers written by hand delete synced rows from inside a trigger;
// those deletes leave tombstones, and the hand-written ones still run.
func TestHandWrittenTriggersStillBehave(t *testing.T) {
	d := seeded(t)
	mustExec(t, d, `INSERT INTO collection (id, tmdb_id, name, created_at, modified_at) VALUES (uid(1), 10, 'C', 0, 0)`)
	mustExec(t, d, `INSERT INTO collection_movie (collection_id, item_id) VALUES (uid(1), uid(1))`)
	mustExec(t, d, `INSERT INTO media_file (id, path, size_bytes, file_modified_at, created_at, modified_at) VALUES (uid(1), '/m/1/a.mp4', 1, 0, 0, 0)`)
	mustExec(t, d, `INSERT INTO edition (id, item_id, created_at, modified_at) VALUES (uid(1), uid(1), 0, 0)`)
	mustExec(t, d, `INSERT INTO edition_file (edition_id, media_file_id) VALUES (uid(1), uid(1))`)
	before, _ := clock(t, d)
	mustExec(t, d, `DELETE FROM collection_movie`)
	mustExec(t, d, `DELETE FROM edition_file`)
	if got := tombstone(t, d, "collection", uid.N(1)); got <= before {
		t.Errorf("emptied TMDB collection tombstone at %d", got)
	}
	if got := tombstone(t, d, "media_file", uid.N(1)); got <= before {
		t.Errorf("orphaned file tombstone at %d", got)
	}
}

func installed(t *testing.T, d db.DBTX) map[string]string {
	t.Helper()
	rows, err := d.Query(`SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND name LIKE 'sync\_%' ESCAPE '\'`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]string{}
	for rows.Next() {
		var name, q string
		if err := rows.Scan(&name, &q); err != nil {
			t.Fatal(err)
		}
		out[name] = q
	}
	return out
}

func TestMigrateInstallsTheGeneratedTriggers(t *testing.T) {
	d := dbtest.Open(t)
	want := replica.V1.Triggers()
	have := installed(t, d)
	if len(have) != len(want) {
		t.Errorf("%d triggers installed, %d generated", len(have), len(want))
	}
	for name, q := range want {
		if have[name] != q {
			t.Errorf("%s installed as %q", name, have[name])
		}
	}
	for _, tb := range replica.V1.Tables {
		for _, op := range []string{"insert", "update", "delete"} {
			if want["sync_"+tb.Source+"_"+op] == "" {
				t.Errorf("%s has no %s trigger", tb.Source, op)
			}
		}
	}
	if want["sync_device_update"] == "" {
		t.Error("device's scope is not watched")
	}
}

// Clients snapshot after an upgrade, which may change what rows hold
// without stamping them, and after the triggers were found changed.
func TestMigrateMovesScopeOnUpgradeOnly(t *testing.T) {
	d := dbtest.Open(t)
	v0, s0 := clock(t, d)
	if v0 == 0 || s0 != v0 {
		t.Errorf("a new database at version %d, scope %d", v0, s0)
	}
	if err := replica.Migrate(d, ""); err != nil {
		t.Fatal(err)
	}
	if v, s := clock(t, d); v != v0 || s != s0 {
		t.Errorf("a restart moved the clock to %d, scope %d", v, s)
	}
	if err := replica.Migrate(d, "9.9.9"); err != nil {
		t.Fatal(err)
	}
	v1, s1 := clock(t, d)
	if v1 <= v0 || s1 != v1 || stamp(t, d, `SELECT release = '9.9.9' FROM sync_clock`) != 1 {
		t.Errorf("a new release left the clock at %d, scope %d", v1, s1)
	}
	mustExec(t, d, `DROP TRIGGER sync_watch_state_update`)
	if err := replica.Migrate(d, "9.9.9"); err != nil {
		t.Fatal(err)
	}
	if v, s := clock(t, d); v <= v1 || s != v {
		t.Errorf("a missing trigger left the clock at %d, scope %d", v, s)
	}
	if installed(t, d)["sync_watch_state_update"] == "" {
		t.Error("the missing trigger was not restored")
	}
}

// Migrations run with no sync trigger and leave their rows at version 0:
// installing the triggers after them tells every client to snapshot.
func TestMigrateAfterAMigrationSnapshots(t *testing.T) {
	d, err := db.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	if err := db.Migrate(d); err != nil {
		t.Fatal(err)
	}
	mustExec(t, d, `INSERT INTO library (id, name, kind, created_at, modified_at) VALUES (uid(1), 'L', 'movies', 0, 0)`)
	if err := replica.Migrate(d, "1.0.0"); err != nil {
		t.Fatal(err)
	}
	if v, s := clock(t, d); v == 0 || s != v || stamp(t, d, `SELECT sync_version FROM library`) != 0 {
		t.Errorf("clock %d, scope %d", v, s)
	}
	if len(installed(t, d)) != len(replica.V1.Triggers()) {
		t.Error("triggers not installed")
	}
}

// entryRanks checks playlist_entry is ranked and versioned with its
// ordering index and synced triggers, and answers its rows as id|rank|version
// in play order.
func entryRanks(t *testing.T, d *sql.DB) []string {
	t.Helper()
	if cols := strs(t, d, `SELECT name FROM pragma_table_info('playlist_entry') WHERE name IN ('position', 'rank', 'sync_version') ORDER BY name`); !slices.Equal(cols, []string{"rank", "sync_version"}) {
		t.Errorf("playlist_entry has %v", cols)
	}
	if cols := strs(t, d, `SELECT name FROM pragma_index_info('playlist_entry_order') ORDER BY seqno`); !slices.Equal(cols, []string{"playlist_id", "rank", "id"}) {
		t.Errorf("playlist_entry_order on %v", cols)
	}
	if have, want := installed(t, d), replica.V1.Triggers(); have["sync_playlist_entry_update"] != want["sync_playlist_entry_update"] || len(have) != len(want) {
		t.Errorf("%d triggers installed, %d generated", len(have), len(want))
	}
	return inOrder(t, d, `SELECT id, rank, sync_version FROM playlist_entry ORDER BY playlist_id, rank, id`)
}

// A rank change is a change a replica sees.
func moveStamps(t *testing.T, d *sql.DB, id uid.ID) {
	t.Helper()
	before, _ := clock(t, d)
	mustExec(t, d, `UPDATE playlist_entry SET rank = 'a0V' WHERE id = ?`, id)
	if got := stamp(t, d, `SELECT sync_version FROM playlist_entry WHERE id = ?`, id); got <= before {
		t.Errorf("a move stamped %d, clock was %d", got, before)
	}
}

func TestNewDatabaseRanksPlaylistEntries(t *testing.T) {
	d := seeded(t)
	mustExec(t, d, `INSERT INTO playlist (id, account_id, name, kind, created_at, modified_at) VALUES (uid(1), uid(1), 'P', 'movies', 0, 0)`)
	mustExec(t, d, `INSERT INTO playlist_entry (id, playlist_id, item_id, rank, added_at, created_at, modified_at)
		VALUES (uid(1), uid(1), uid(1), 'a0', 0, 0, 0), (uid(2), uid(1), uid(2), 'a1', 0, 0, 0)`)
	v, _ := clock(t, d)
	if got := entryRanks(t, d); !slices.Equal(got, []string{fmt.Sprintf("%s|a0|%d", u(1), v-1), fmt.Sprintf("%s|a1|%d", u(2), v)}) {
		t.Errorf("entries %v, clock %d", got, v)
	}
	moveStamps(t, d, uid.N(2))
}

// A sync trigger the generator no longer writes, as an older build left
// it, is replaced by V1's on the next start, the rows staying at their
// versions and every client told to snapshot.
func TestMigrateReplacesAnOlderBuildsTriggers(t *testing.T) {
	d, err := db.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	if err := db.Migrate(d); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`INSERT INTO account (id, kind, name, created_at, modified_at) VALUES (uid(1), 'adult', 'A', 0, 0)`,
		`INSERT INTO library (id, name, kind, created_at, modified_at) VALUES (uid(1), 'L', 'movies', 0, 0)`,
		`INSERT INTO item (id, library_id, kind, parsed_title, added_at, created_at, modified_at) VALUES (uid(1), uid(1), 'movie', 'M', 0, 0, 0)`,
		`INSERT INTO playlist (id, account_id, name, kind, created_at, modified_at) VALUES (uid(1), uid(1), 'P', 'movies', 0, 0)`,
		`INSERT INTO playlist_entry (id, playlist_id, item_id, rank, added_at, created_at, modified_at)
			VALUES (uid(3), uid(1), uid(1), 'a0', 0, 0, 0), (uid(1), uid(1), uid(1), 'a2', 0, 0, 0), (uid(2), uid(1), uid(1), 'a1', 0, 0, 0)`,
		`CREATE TRIGGER sync_playlist_entry_update AFTER UPDATE OF rank ON playlist_entry
			WHEN OLD.rank IS NOT NEW.rank BEGIN UPDATE sync_clock SET version = version + 1; END`,
	} {
		mustExec(t, d, q)
	}
	if err := replica.Migrate(d, "1.0.0"); err != nil {
		t.Fatal(err)
	}
	if got := entryRanks(t, d); !slices.Equal(got, []string{u(3) + "|a0|0", u(2) + "|a1|0", u(1) + "|a2|0"}) {
		t.Errorf("entries %v", got)
	}
	if v, s := clock(t, d); v == 0 || s != v {
		t.Errorf("clock %d, scope %d", v, s)
	}
	moveStamps(t, d, uid.N(1))
}

// A database a release before sort titles synced has them filled by the
// upgrade, which tells every client to snapshot; after it, a change of the
// title a movie shows sends the movie's row with its new sort title.
func TestSortTitlesReachReplicas(t *testing.T) {
	d, err := db.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	if err := db.MigrateTo(d, 1); err != nil {
		t.Fatal(err)
	}
	// The first schema's account has no skip amounts and its items no
	// audience, so no trigger of that release reads them; nor did one re-send
	// rows leaving a household's scope, which reads later tables.
	first := replica.V1
	first.Rereads = slices.DeleteFunc(slices.Clone(first.Rereads), func(r replica.Reread) bool { return r.Leave })
	first.Tables = slices.Clone(first.Tables)
	for i, tb := range first.Tables {
		first.Tables[i].Cols = slices.DeleteFunc(slices.Clone(tb.Cols), func(c replica.Col) bool {
			return strings.HasPrefix(c.Name, "skip_") || strings.HasSuffix(c.Name, "_language") || c.Name == "audience" || c.Name == "kids_content" || c.Name == "shown_audience"
		})
	}
	for _, q := range first.Triggers() {
		// A table a later migration makes has no trigger before it.
		if _, err := d.Exec(q); err != nil && !strings.Contains(err.Error(), "no such table") {
			t.Fatal(err)
		}
	}
	mustExec(t, d, `UPDATE sync_clock SET release = '0.22.0'`)
	mustExec(t, d, `INSERT INTO server_info (id, name, metadata_source, metadata_mode, created_at, modified_at) VALUES (1, 'S', 'local', 'preferred', 0, 0)`)
	// The fixture's items as that schema marked them.
	mustExec(t, d, strings.NewReplacer("sort_title, audience,", "sort_title, kids_content,", "'kids'", "1", "'everyone'", "0", "'adults'", "0").Replace(fixture))
	mustExec(t, d, elsewhere)
	mustExec(t, d, `UPDATE item SET parsed_title = 'The G Movie' WHERE id = uid(1)`)
	held, _ := clock(t, d)
	if err := replica.Migrate(d, "0.23.0"); err != nil {
		t.Fatal(err)
	}
	s := syncOf(t, d)
	if p := changes(t, s, uid.N(201), &held, "", 100); p.Mode != replica.Snapshot {
		t.Errorf("after the upgrade: %s", p.Mode)
	}
	r, _ := snapshotOf(t, s, uid.N(201))
	if got := rowsOf(t, r, `SELECT sort_title FROM item WHERE id = uid(1)`); !slices.Equal(got, []string{"G Movie"}) {
		t.Errorf("snapshot sort title %v", got)
	}
	v, _ := clock(t, d)
	mustExec(t, d, `UPDATE item_metadata SET title = 'A Quiet Place' WHERE item_id = uid(1) AND source = 'local'`)
	got, _ := pass(t, s, uid.N(201), v, 100, nil)
	if !slices.ContainsFunc(got, func(g string) bool {
		return g == "item:["+u(1)+"]=["+u(1)+" "+u(1)+" <nil> movie The G Movie <nil> <nil> <nil> <nil> <nil> <nil> Quiet Place 0 <nil> <nil> <nil> kids]"
	}) {
		t.Errorf("after a title change %v", got)
	}
}

// Rows re-sent together each take a version of their own, so no page of a
// pass ends inside a version and skips the rest of it.
func TestRereadsGiveEachRowItsOwnVersion(t *testing.T) {
	d := seeded(t)
	mustExec(t, d, `INSERT INTO server_info (id, name, metadata_source, metadata_mode, created_at, modified_at) VALUES (1, 'S', 'local', 'preferred', 0, 0)`)
	v0, _ := clock(t, d)
	mustExec(t, d, `UPDATE server_info SET metadata_source = 'remote'`)
	v1, _ := clock(t, d)
	got := strs(t, d, `SELECT sync_version FROM item WHERE id IN (uid(1), uid(2)) ORDER BY sync_version`)
	if len(got) != 2 || got[0] == got[1] || stamp(t, d, `SELECT min(sync_version) FROM item`) <= v0 ||
		stamp(t, d, `SELECT max(sync_version) FROM item`) > v1 {
		t.Errorf("movies re-sent at %v, clock %d to %d", got, v0, v1)
	}
}
