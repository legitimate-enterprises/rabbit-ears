package db_test

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/uid"
)

func open(t *testing.T) *sql.DB {
	t.Helper()
	d, err := db.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	return d
}

func migrated(t *testing.T) *sql.DB {
	t.Helper()
	d := open(t)
	if err := db.Migrate(d); err != nil {
		t.Fatal(err)
	}
	return d
}

func TestMigrateFromEmpty(t *testing.T) {
	d := migrated(t)
	if v, _ := db.Version(d); v != db.LatestVersion() || v < 1 {
		t.Fatalf("version = %d", v)
	}
	var fk int
	if err := d.QueryRow(`PRAGMA foreign_keys`).Scan(&fk); err != nil || fk != 1 {
		t.Fatalf("foreign_keys = %d, %v", fk, err)
	}
	if err := db.Migrate(d); err != nil {
		t.Fatalf("second Migrate must be a no-op: %v", err)
	}
}

func TestMigrateRefusesNewerDatabase(t *testing.T) {
	d := migrated(t)
	if _, err := d.Exec(`INSERT INTO schema_migration VALUES (999,'x',0)`); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(d); err == nil {
		t.Fatal("want error for newer database")
	}
}

func TestTimeIsUTCInstant(t *testing.T) {
	loc := time.FixedZone("x", -7*3600)
	in := time.Date(2026, 1, 2, 3, 4, 5, 6000000, loc)
	out := db.FromMs(db.Ms(in))
	if !out.Equal(in) || out.Location() != time.UTC {
		t.Fatalf("got %v", out)
	}
}

func TestWrapConstraints(t *testing.T) {
	d := migrated(t)
	ins := `INSERT INTO library (id, name, kind, created_at, modified_at) VALUES (?, ?, 'movies', 1, 1)`
	a := uid.New()
	if _, err := d.Exec(ins, a, "a"); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(ins, uid.New(), "a"); !isErr(db.Wrap(err), db.ErrConflict) {
		t.Fatalf("unique: %v", db.Wrap(err))
	}
	// A client that sends an id already taken.
	if _, err := d.Exec(ins, a, "b"); !isErr(db.Wrap(err), db.ErrConflict) {
		t.Fatalf("primary key: %v", db.Wrap(err))
	}
	_, err := d.Exec(`INSERT INTO library_folder (id, library_id, path, created_at, modified_at) VALUES (?, ?, '/x', 1, 1)`, uid.New(), uid.N(99))
	if !isErr(db.Wrap(err), db.ErrReference) {
		t.Fatalf("fk: %v", db.Wrap(err))
	}
}

func isErr(err, target error) bool {
	return err != nil && strings.Contains(err.Error(), target.Error())
}

func TestIn(t *testing.T) {
	d := migrated(t)
	ids := []uid.ID{uid.N(1), uid.N(2), uid.N(3)}
	for i, id := range ids {
		if _, err := d.Exec(`INSERT INTO library (id, name, kind, created_at, modified_at) VALUES (?, ?, 'movies', 1, 1)`, id, fmt.Sprint(i)); err != nil {
			t.Fatal(err)
		}
	}
	in, args := db.In([]uid.ID{uid.N(3), uid.N(1)})
	rows, err := d.Query(`SELECT id FROM library WHERE id IN `+in+` ORDER BY id`, args...) //nolint:gosec // placeholders only
	got, err := db.Collect(rows, err, db.Column[uid.ID])
	if err != nil || !slices.Equal(got, []uid.ID{uid.N(1), uid.N(3)}) {
		t.Fatalf("%v %v", got, err)
	}
}

// The table classes of the v2 schema: U people create (audit timestamps and
// who), S the system keeps (audit timestamps), C keyed by other rows, B
// bookkeeping.
var (
	userTables = []string{"library", "library_folder", "household", "account", "join_code", "playlist",
		"playlist_entry", "station", "station_time", "sso_provider", "cover", "download",
		"profile_offer", "occasion", "friend_request", "smart_list", "api_key", "webhook", "extension", "watch_together", "device", "task",
		"identity_review", "media_request"}
	systemTables = []string{"track", "chapter", "playback_session", "task_run",
		"throughput_sample", "log_entry", "genre", "person", "credit", "seek_preview", "device_link", "item",
		"edition", "media_file", "station_program", "account_identity", "conversion",
		"identity_evidence", "smart_group", "smart_condition", "collection", "password_reset"}
	keyedTables = []string{"account_allow", "session_plan_entry", "watch_state", "collection_movie",
		"edition_file", "station_day", "station_loop", "playlist_share", "watch_together_member",
		"item_metadata", "item_genre", "household_member", "adult_link", "api_key_operation", "playlist_household_share",
		"item_keyword", "occasion_keyword", "occasion_item", "occasion_exclusion", "occasion_phrase",
		"occasion_date", "song_release", "favorite", "favorite_collection", "favorite_playlist", "friendship", "friend_request_decline", "profile_offer_decline", "keyframe_probe", "keyframe",
		"client_log_entry", "log_part", "play", "default_playlist_given", "home_row", "account_visible",
		"playlist_progress", "collection_progress", "identity_evidence_country", "media_request_season", "media_request_requester",
		"webhook_kind", "extension_nav"}
	bookTables = []string{"server_info", "sync_clock",
		"sync_tombstone", "sync_action", "schema_migration", "sync_scope"}
	syncedTables = []string{"account", "account_allow", "adult_link", "chapter", "collection",
		"collection_movie", "cover", "credit", "download", "edition", "edition_file", "favorite", "favorite_collection", "favorite_playlist", "genre", "household",
		"household_member", "item", "item_genre", "item_keyword", "item_metadata", "library", "media_file",
		"occasion", "occasion_exclusion", "occasion_item", "occasion_keyword", "occasion_phrase", "person",
		"playlist", "playlist_entry", "playlist_household_share", "playlist_share", "profile_offer", "profile_offer_decline",
		"server_info", "station", "station_day", "station_loop", "station_program", "station_time", "track",
		"watch_state", "friendship", "friend_request", "friend_request_decline", "smart_list", "home_row", "account_visible",
		"playlist_progress", "collection_progress"}
	// Id columns without a foreign key, and BLOB columns that are not ids.
	unkeyedIDs = []string{"server_info.server_id", "log_entry.session_id", "log_entry.item_id", "log_part.ref_id", "station_loop.entry_id",
		"station_loop.item_id", "conversion.audio_track_id", "conversion.burn_track_id", "sync_action.uuid"}
	notIDBlobs = []string{"cover.jpeg", "server_info.tls_key", "server_info.tls_certificate", "sync_tombstone.k1", "sync_tombstone.k2", "sync_tombstone.k3"}
	// Columns named like ids that hold something else.
	notIDs = map[string]string{"genre.tmdb_id": "INTEGER", "person.tmdb_id": "INTEGER",
		"collection.tmdb_id": "INTEGER", "item_metadata.provider_id": "INTEGER",
		"item_keyword.keyword_id": "INTEGER", "occasion_keyword.keyword_id": "INTEGER",
		"sso_provider.client_id": "TEXT", "item_metadata.external_id": "TEXT",
		"identity_evidence.external_id": "TEXT", "song_release.release_id": "TEXT",
		"song_release.release_group_id": "TEXT", "server_info.id": "INTEGER",
		"sync_clock.id": "INTEGER", "media_request.tmdb_id": "INTEGER", "media_request.tvdb_id": "INTEGER",
		"api_key_operation.operation_id": "TEXT"}
)

type column struct {
	name, typ     string
	notNull       bool
	pk            int
	dflt          sql.NullString
	parent, onDel string
}

func columns(t *testing.T, d *sql.DB, table string) []column {
	t.Helper()
	rows, err := d.Query(`SELECT name, type, "notnull", pk, dflt_value FROM pragma_table_info(?) ORDER BY cid`, table)
	cs, err := db.Collect(rows, err, func(s db.Scanner) (column, error) {
		var c column
		return c, s.Scan(&c.name, &c.typ, &c.notNull, &c.pk, &c.dflt)
	})
	if err != nil {
		t.Fatal(err)
	}
	rows, err = d.Query(`SELECT "from", "table", "to", on_delete FROM pragma_foreign_key_list(?)`, table)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var from, parent, to, onDel string
		if err := rows.Scan(&from, &parent, &to, &onDel); err != nil {
			t.Fatal(err)
		}
		if to != "id" {
			t.Errorf("%s.%s references %s.%s, not an id", table, from, parent, to)
		}
		for i := range cs {
			if cs[i].name == from {
				cs[i].parent, cs[i].onDel = parent, onDel
			}
		}
	}
	return cs
}

func names(t *testing.T, d *sql.DB, typ string) []string {
	t.Helper()
	rows, err := d.Query(`SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name`, typ)
	ns, err := db.Collect(rows, err, db.Column[string])
	if err != nil {
		t.Fatal(err)
	}
	return ns
}

func sorted(ss ...[]string) []string {
	out := slices.Concat(ss...)
	slices.Sort(out)
	return out
}

// The baseline follows the v2 table rules: UUIDv7 BLOB keys, audit columns by
// class, no AUTOINCREMENT, ids BLOB everywhere they are held.
func TestBaselineFollowsTheTableRules(t *testing.T) {
	d := migrated(t)
	if got, want := names(t, d, "table"), sorted(userTables, systemTables, keyedTables, bookTables); !slices.Equal(got, want) {
		t.Fatalf("tables\n%v\nwant\n%v", got, want)
	}
	var n int
	if err := d.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE name = 'sqlite_sequence'
		OR sql LIKE '%AUTOINCREMENT%' OR sql LIKE '%WITHOUT ROWID%'`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("AUTOINCREMENT or WITHOUT ROWID: %d %v", n, err)
	}
	ids := map[string]bool{} // tables keyed by a UUIDv7
	for _, tb := range slices.Concat(userTables, systemTables) {
		ids[tb] = true
	}
	for _, tb := range names(t, d, "table") {
		cs := columns(t, d, tb)
		has := map[string]column{}
		for _, c := range cs {
			has[c.name] = c
		}
		_, synced := has["sync_version"]
		if synced != slices.Contains(syncedTables, tb) {
			t.Errorf("%s: sync_version %v", tb, synced)
		}
		if ids[tb] {
			if c := cs[0]; c.name != "id" || c.typ != "BLOB" || !c.notNull || c.pk != 1 {
				t.Errorf("%s: first column %+v, want id BLOB NOT NULL PRIMARY KEY", tb, c)
			}
			for _, c := range cs[1:] {
				if c.pk != 0 {
					t.Errorf("%s: %s is in the primary key", tb, c.name)
				}
			}
			for _, a := range []string{"created_at", "modified_at"} {
				if c, ok := has[a]; !ok || c.typ != "INTEGER" || !c.notNull || c.dflt.Valid {
					t.Errorf("%s: %s %+v, want INTEGER NOT NULL without a default", tb, a, c)
				}
			}
		}
		user := slices.Contains(userTables, tb) || tb == "server_info"
		for _, a := range []string{"created_by", "modified_by"} {
			c, ok := has[a]
			if ok != user {
				t.Errorf("%s: %s present %v", tb, a, ok)
			} else if ok && (c.typ != "BLOB" || c.notNull || c.parent != "account" || c.onDel != "SET NULL") {
				t.Errorf("%s: %s %+v, want a nullable BLOB to account ON DELETE SET NULL", tb, a, c)
			}
		}
		if _, ok := has["modified_at"]; !ids[tb] && ok && tb != "server_info" {
			t.Errorf("%s: modified_at on a keyed table", tb)
		}
		for _, c := range cs {
			q := tb + "." + c.name
			switch {
			case c.name == "updated_at":
				t.Errorf("%s: updated_at", q)
			case notIDs[q] != "":
				if c.typ != notIDs[q] {
					t.Errorf("%s: %s, want %s", q, c.typ, notIDs[q])
				}
			case c.parent != "":
				if !ids[c.parent] {
					t.Errorf("%s references %s, which has no UUID key", q, c.parent)
				}
				if c.typ != "BLOB" {
					t.Errorf("%s: %s, want BLOB", q, c.typ)
				}
			case c.name == "id" && ids[tb], slices.Contains(unkeyedIDs, q), slices.Contains(notIDBlobs, q):
				if c.typ != "BLOB" {
					t.Errorf("%s: %s, want BLOB", q, c.typ)
				}
			case c.typ == "BLOB":
				t.Errorf("%s: BLOB but neither an id nor listed", q)
			case strings.HasSuffix(c.name, "_id") || c.name == "id":
				t.Errorf("%s: %s, looks like an id that is not one", q, c.typ)
			}
		}
	}
	for _, q := range []string{"conversion.audio_track_id", "conversion.burn_track_id"} {
		tb, col, _ := strings.Cut(q, ".")
		for _, c := range columns(t, d, tb) {
			if c.name == col && (!c.notNull || c.dflt.String != "x''") {
				t.Errorf("%s: %+v, want NOT NULL DEFAULT x''", q, c)
			}
		}
	}
	for tb, col := range map[string]string{"watch_state": "changed_at", "media_file": "file_modified_at", "conversion": "source_modified_at"} {
		if err := d.QueryRow(`SELECT COUNT(*) FROM pragma_table_info(?) WHERE name = ?`, tb, col).Scan(&n); err != nil || n != 1 {
			t.Errorf("%s.%s missing", tb, col)
		}
	}
	idx := names(t, d, "index")
	for _, tb := range syncedTables {
		if !slices.Contains(idx, tb+"_sync") {
			t.Errorf("index %s_sync missing", tb)
		}
	}
	if got := names(t, d, "view"); !slices.Equal(got, []string{"account_visible_rule", "credit_shown", "item_file", "item_genre_shown",
		"item_keyword_shown", "item_shown", "item_sort", "membership", "metadata_setting", "playlist_reach", "profile_home_row"}) {
		t.Errorf("views %v", got)
	}
	// Sync triggers are installed by internal/replica, never by a migration.
	if got := names(t, d, "trigger"); !slices.Equal(got, []string{"collection_tmdb_empty", "edition_file_orphan",
		"item_sort_insert", "item_sort_metadata_delete", "item_sort_metadata_insert", "item_sort_metadata_update",
		"item_sort_setting_update", "item_sort_update", "play_forgotten", "smart_account_insert", "smart_credit_delete", "smart_credit_insert", "smart_credit_update",
		"smart_edition_delete", "smart_edition_file_delete", "smart_edition_file_insert", "smart_edition_insert",
		"smart_edition_update", "smart_favorite_delete", "smart_favorite_insert", "smart_genre_update", "smart_item_delete",
		"smart_item_genre_delete", "smart_item_genre_insert", "smart_item_genre_update", "smart_item_insert", "smart_item_update",
		"smart_library_insert", "smart_media_file_update", "smart_metadata_delete", "smart_metadata_insert", "smart_metadata_update",
		"smart_person_update", "smart_play_delete", "smart_play_insert", "smart_playlist_owner", "smart_server_info_update", "smart_track_delete", "smart_track_insert",
		"smart_track_update", "smart_watch_delete", "smart_watch_insert", "smart_watch_update",
		"visible_account_delete", "visible_account_insert", "visible_account_update", "visible_friend_request_decline_delete",
		"visible_friend_request_decline_insert", "visible_friend_request_delete",
		"visible_friend_request_insert", "visible_friend_request_update", "visible_friendship_delete", "visible_friendship_insert",
		"visible_household_member_delete", "visible_household_member_insert", "visible_profile_offer_decline_delete",
		"visible_profile_offer_decline_insert", "visible_profile_offer_delete",
		"visible_profile_offer_insert", "visible_profile_offer_update"}) {
		t.Errorf("triggers %v", got)
	}
}

func TestBaselineSeedsItsRows(t *testing.T) {
	d := open(t)
	if err := db.MigrateTo(d, 10); err != nil {
		t.Fatal(err)
	}
	var clock string
	if err := d.QueryRow(`SELECT id || version || scope_version || purged_version || '[' || release || ']' FROM sync_clock`).Scan(&clock); err != nil {
		t.Fatal(err)
	}
	if clock != "1000[]" {
		t.Fatalf("sync_clock %s", clock)
	}
	rows, err := d.Query(`SELECT o.id, o.name || ':' || o.holiday || ':' || o.days_before || ':' || o.days_after || ':' ||
			o.created_at || ':' || o.modified_at || ':' || COALESCE(o.created_by, o.modified_by, '-') || ':' ||
			(SELECT group_concat(keyword_id) FROM occasion_keyword k WHERE k.occasion_id = o.id) || ':' ||
			(SELECT COUNT(*) FROM occasion_seed s WHERE s.occasion_id = o.id)
		FROM occasion o ORDER BY o.id`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	var got []string
	for rows.Next() {
		var id uid.ID
		var s string
		if err := rows.Scan(&id, &s); err != nil {
			t.Fatal(err)
		}
		got = append(got, id.String()+" "+s)
	}
	want := []string{
		"00000000-0000-7000-9000-000000000001 Christmas:christmas:30:5:0:0:-:207317:1",
		"00000000-0000-7000-9000-000000000002 Halloween:halloween:30:1:0:0:-:3335:1",
		"00000000-0000-7000-9000-000000000003 May the 4th:may-the-4th:14:1:0:0:-:371623:1",
		"00000000-0000-7000-9000-000000000004 National Dog Day:national-dog-day:14:1:0:0:-:15162:1",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("occasions\n%q\nwant\n%q", got, want)
	}
	for _, s := range want {
		id, err := uid.Parse(s[:36])
		if err != nil {
			t.Fatal(err)
		}
		if id.Compare(uid.N(1<<48-1)) <= 0 || id.Compare(uid.New()) >= 0 {
			t.Errorf("%s collides with the ids tests or the server mint", id)
		}
	}
}

// copies lists the database copies beside path, oldest schema first.
func copies(t *testing.T, path string) []string {
	t.Helper()
	names, err := filepath.Glob(filepath.Join(filepath.Dir(path), "backups", "*.db"))
	if err != nil {
		t.Fatal(err)
	}
	for i, n := range names {
		names[i] = filepath.Base(n)
	}
	return names
}

// needs gives the runner, for the test, a set of that many migrations, each
// adding a table.
func needs(t *testing.T, versions int) {
	t.Helper()
	set := fstest.MapFS{}
	for v := 1; v <= versions; v++ {
		set[fmt.Sprintf("migrations/%04d_step.sql", v)] = &fstest.MapFile{Data: fmt.Appendf(nil, "CREATE TABLE step%d (x INTEGER);", v)}
	}
	db.UseMigrations(t, set)
}

// A server refuses a database a newer one has migrated, so the copy from
// before a migration is the only way back to the older server.
func TestMigrateCopiesTheDatabaseBeforeChangingIt(t *testing.T) {
	needs(t, 2)
	path := filepath.Join(t.TempDir(), "rabbit-ears.db")
	d, err := db.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	latest := db.LatestVersion()
	if err := db.MigrateTo(d, latest-1); err != nil {
		t.Fatal(err)
	}
	if got := copies(t, path); len(got) != 0 {
		t.Fatalf("an empty database has nothing to copy, got %v", got)
	}
	if err := db.Migrate(d); err != nil {
		t.Fatal(err)
	}
	want := fmt.Sprintf("rabbit-ears-v%04d.db", latest-1)
	if got := copies(t, path); len(got) != 1 || got[0] != want {
		t.Fatalf("copies = %v, want [%s]", got, want)
	}
	c, err := db.Open(filepath.Join(filepath.Dir(path), "backups", want))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	if v, err := db.Version(c); err != nil || v != latest-1 {
		t.Fatalf("the copy is at schema version %d (%v), want %d", v, err, latest-1)
	}
	if err := db.Migrate(d); err != nil {
		t.Fatal(err)
	}
	if got := copies(t, path); len(got) != 1 {
		t.Fatalf("a database already up to date was copied again: %v", got)
	}
}

func TestMigrateKeepsTheNewestFiveCopies(t *testing.T) {
	needs(t, 8)
	path := filepath.Join(t.TempDir(), "rabbit-ears.db")
	d, err := db.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	latest := db.LatestVersion()
	for v := latest - 7; v <= latest; v++ {
		if err := db.MigrateTo(d, v); err != nil {
			t.Fatal(err)
		}
	}
	var want []string
	for v := latest - 5; v < latest; v++ {
		want = append(want, fmt.Sprintf("rabbit-ears-v%04d.db", v))
	}
	if got := copies(t, path); strings.Join(got, " ") != strings.Join(want, " ") {
		t.Fatalf("copies = %v, want %v", got, want)
	}
}

func TestMigrateRefusesWithoutACopy(t *testing.T) {
	needs(t, 2)
	path := filepath.Join(t.TempDir(), "rabbit-ears.db")
	d, err := db.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	latest := db.LatestVersion()
	if err := db.MigrateTo(d, latest-1); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(filepath.Dir(path), "backups"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(d); err == nil {
		t.Fatal("migrated a database it could not copy first")
	}
	if v, err := db.Version(d); err != nil || v != latest-1 {
		t.Fatalf("schema version %d (%v), want %d untouched", v, err, latest-1)
	}
}

// itemRows is every item row as text, each column but those left out.
func itemRows(t *testing.T, d *sql.DB, leave ...string) []string {
	t.Helper()
	rows, err := d.Query(`SELECT name FROM pragma_table_info('item') ORDER BY cid`)
	cols, err := db.Collect(rows, err, db.Column[string])
	if err != nil {
		t.Fatal(err)
	}
	cols = slices.DeleteFunc(cols, func(c string) bool { return slices.Contains(leave, c) })
	q := `SELECT quote(` + strings.Join(cols, `) || ',' || quote(`) + `) FROM item ORDER BY id` //nolint:gosec // column names
	rows, err = d.Query(q)
	got, err := db.Collect(rows, err, db.Column[string])
	if err != nil {
		t.Fatal(err)
	}
	return got
}

// Migrating a database whose libraries were scanned before sort titles
// files every movie and show by the title it shows and changes no other
// column or row; its statements run again change nothing.
func TestMigrationFillsSortTitlesOfMoviesAndShows(t *testing.T) {
	d := open(t)
	if err := db.MigrateTo(d, 1); err != nil {
		t.Fatal(err)
	}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := d.Exec(q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	exec(`INSERT INTO server_info (id, name, metadata_source, metadata_mode, created_at, modified_at) VALUES (1, 'S', 'local', 'preferred', 0, 0)`)
	for i, kind := range []string{"movies", "tv", "music"} {
		exec(`INSERT INTO library (id, name, kind, created_at, modified_at) VALUES (?, ?, ?, 0, 0)`, uid.N(i+1), kind, kind)
	}
	add := func(id, lib int, parent *uid.ID, kind, parsed string, sort any) uid.ID {
		exec(`INSERT INTO item (id, library_id, parent_id, kind, parsed_title, sort_title, added_at, created_at, modified_at)
			VALUES (?, ?, ?, ?, ?, ?, 5, 6, 7)`, uid.N(id), uid.N(lib), parent, kind, parsed, sort)
		return uid.N(id)
	}
	meta := func(id uid.ID, source, title string) {
		exec(`INSERT INTO item_metadata (item_id, source, provider, status, title) VALUES (?, ?, 'tmdb', 'matched', ?)`, id, source, title)
	}
	meta(add(10, 1, nil, "movie", "Matrix", nil), "remote", "The Matrix")
	quiet := add(11, 1, nil, "movie", "quiet place", nil)
	meta(quiet, "remote", "Quiet")
	meta(quiet, "local", "A Quiet Place")
	add(12, 1, nil, "movie", "Die Hard", nil)
	add(13, 1, nil, "movie", "An Education", "zzz")
	show := add(20, 2, nil, "show", "The Office", nil)
	season := add(21, 2, &show, "season", "The Season", nil)
	add(22, 2, &season, "episode", "A Pilot", nil)
	add(30, 3, nil, "artist", "The Beatles", "Beatles")
	add(31, 3, nil, "artist", "A Tribe Called Quest", nil)
	before := itemRows(t, d, "sort_title")

	if err := db.MigrateTo(d, 2); err != nil {
		t.Fatal(err)
	}
	rows, err := d.Query(`SELECT parsed_title || '=' || COALESCE(sort_title, '-') FROM item ORDER BY id`)
	got, err := db.Collect(rows, err, db.Column[string])
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"Matrix=Matrix", "quiet place=Quiet Place", "Die Hard=Die Hard", "An Education=Education", "The Office=Office",
		"The Season=-", "A Pilot=-", "The Beatles=Beatles", "A Tribe Called Quest=-"}
	if !slices.Equal(got, want) {
		t.Errorf("sort titles\n%q\nwant\n%q", got, want)
	}
	if after := itemRows(t, d, "sort_title"); !slices.Equal(after, before) {
		t.Errorf("other columns changed\n%q\nwas\n%q", after, before)
	}
	migrated := itemRows(t, d)
	body, err := os.ReadFile(filepath.Join("migrations", "0002_sort_title.sql"))
	if err != nil {
		t.Fatal(err)
	}
	exec(string(body))
	if again := itemRows(t, d); !slices.Equal(again, migrated) {
		t.Errorf("run again\n%q\nwas\n%q", again, migrated)
	}
}

func TestMigrationGivesEveryOccasionTheDefaultWash(t *testing.T) {
	d := open(t)
	if err := db.MigrateTo(d, 6); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateTo(d, 8); err != nil {
		t.Fatal(err)
	}
	rows, err := d.Query(`SELECT name || '=' || wash_strength || ',' || wash_brightness || ',' || wash_sharpness || ',' || wash_reach
		FROM occasion ORDER BY name`)
	got, err := db.Collect(rows, err, db.Column[string])
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"Christmas=200,15,0,100", "Halloween=200,15,0,100", "May the 4th=200,15,0,100", "National Dog Day=200,15,0,100"}; !slices.Equal(got, want) {
		t.Fatalf("%q, want %q", got, want)
	}
	for _, set := range []string{"wash_strength = 99", "wash_strength = 401", "wash_brightness = -1", "wash_brightness = 61",
		"wash_sharpness = -1", "wash_sharpness = 71", "wash_reach = 59", "wash_reach = 161", "wash_reach = NULL"} {
		if _, err := d.Exec(`UPDATE occasion SET ` + set); err == nil { //nolint:gosec // fixed strings
			t.Errorf("%s is allowed", set)
		}
	}
	if _, err := d.Exec(`UPDATE occasion SET wash_strength = 400, wash_brightness = 60, wash_sharpness = 70, wash_reach = 160`); err != nil {
		t.Errorf("the upper bounds: %v", err)
	}
}

// A server upgraded from before May the 4th and National Dog Day gets them
// as new servers do, but keeps an occasion an admin already gave either name.
func TestMigrationAddsMayThe4thAndNationalDogDay(t *testing.T) {
	d := open(t)
	if err := db.MigrateTo(d, 7); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(`INSERT INTO occasion (id, name, month, day, days_before, days_after, created_at, modified_at)
		VALUES (?, 'may the 4TH', 5, 4, 3, 0, 1, 1)`, uid.N(1)); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateTo(d, 8); err != nil {
		t.Fatal(err)
	}
	rows, err := d.Query(`SELECT name || ':' || COALESCE(holiday, month || '/' || day) || ':' || days_before || ':' || days_after || ':' ||
			COALESCE((SELECT group_concat(keyword_id) FROM occasion_keyword k WHERE k.occasion_id = o.id), '-') || ':' ||
			(SELECT COUNT(*) FROM occasion_seed s WHERE s.occasion_id = o.id)
		FROM occasion o ORDER BY o.name`)
	got, err := db.Collect(rows, err, db.Column[string])
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"Christmas:christmas:30:5:207317:1", "Halloween:halloween:30:1:3335:1", "may the 4TH:5/4:3:0:-:0",
		"National Dog Day:national-dog-day:14:1:15162:1"}
	if !slices.Equal(got, want) {
		t.Fatalf("%q, want %q", got, want)
	}
}

func TestMigrationGivesEveryAccountTenSecondSkips(t *testing.T) {
	d := open(t)
	if err := db.MigrateTo(d, 12); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(`INSERT INTO account (id, kind, email, name, created_at, modified_at) VALUES (?, 'adult', 'a@x', 'A', 1, 1)`,
		uid.N(1)); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateTo(d, 13); err != nil {
		t.Fatal(err)
	}
	var skips string
	if err := d.QueryRow(`SELECT skip_forward_seconds || ',' || skip_back_seconds FROM account`).Scan(&skips); err != nil || skips != "10,10" {
		t.Fatalf("%q %v, want 10,10", skips, err)
	}
	for _, col := range []string{"skip_forward_seconds", "skip_back_seconds"} {
		for _, bad := range []string{"0", "15", "90", "NULL"} {
			if _, err := d.Exec(`UPDATE account SET ` + col + ` = ` + bad); err == nil { //nolint:gosec // fixed strings
				t.Errorf("%s = %s is allowed", col, bad)
			}
		}
		for _, s := range []int{10, 20, 30, 60} {
			if _, err := d.Exec(`UPDATE account SET `+col+` = ?`, s); err != nil { //nolint:gosec // fixed strings
				t.Errorf("%s = %d: %v", col, s, err)
			}
		}
	}
}

// Migration 18 makes linked adults friends and readdresses each pending
// offer to the email of the adult it was made to.
func TestLinkedAdultsBecomeFriendsAndOffersNameAnEmail(t *testing.T) {
	d := open(t)
	if err := db.MigrateTo(d, 17); err != nil {
		t.Fatal(err)
	}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := d.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	a, b, c, h, kid, o := []byte{1}, []byte{2}, []byte{3}, []byte{4}, []byte{5}, []byte{6}
	for _, x := range [][]byte{a, b, c} {
		exec(`INSERT INTO account (id, kind, email, name, created_at, modified_at) VALUES (?, 'adult', ?, 'x', 0, 0)`, x,
			fmt.Sprintf("%d@example.test", x[0]))
	}
	exec(`INSERT INTO household (id, name, adult_id, created_at, modified_at) VALUES (?, 'Home', ?, 0, 0)`, h, a)
	exec(`INSERT INTO account (id, kind, name, household_id, created_at, modified_at) VALUES (?, 'kid', 'k', ?, 0, 0)`, kid, h)
	exec(`INSERT INTO adult_link (a_id, b_id, tv, created_at) VALUES (?, ?, 1, 7), (?, ?, 0, 8)`, a, b, a, c)
	exec(`INSERT INTO friendship (a_id, b_id, created_at) VALUES (?, ?, 5)`, a, c)
	exec(`INSERT INTO profile_offer (id, profile_id, household_id, from_id, to_id, created_at, modified_at) VALUES (?, ?, ?, ?, ?, 9, 9)`,
		o, kid, h, a, b)
	if err := db.Migrate(d); err != nil {
		t.Fatal(err)
	}
	rows, err := d.Query(`SELECT hex(a_id) || hex(b_id) || ':' || created_at FROM friendship ORDER BY a_id, b_id`)
	got, err := db.Collect(rows, err, db.Column[string])
	if err != nil || !slices.Equal(got, []string{"0102:7", "0103:5"}) {
		t.Fatalf("each linked pair is friends once, a friendship already there kept: %v %v", got, err)
	}
	var links int
	var email string
	var created, left int64
	if err := d.QueryRow(`SELECT (SELECT COUNT(*) FROM adult_link), email, created_at, expires_at - unixepoch() * 1000
		FROM profile_offer WHERE id = ?`, o).Scan(&links, &email, &created, &left); err != nil {
		t.Fatal(err)
	}
	if links != 0 || email != "2@example.test" || created != 9 || left < 29*86400e3 || left > 30*86400e3 {
		t.Fatalf("links %d, offer to %q made at %d with %d ms left", links, email, created, left)
	}
}

// Migration 24 makes Watch together a lobby: its members keep their place
// without roles, a third may join, and the window to join goes.
func TestMigrationMakesWatchTogetherALobby(t *testing.T) {
	d := open(t)
	if err := db.MigrateTo(d, 23); err != nil {
		t.Fatal(err)
	}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := d.Exec(q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	a, b, c, h, lib, it, w := uid.N(1), uid.N(2), uid.N(3), uid.N(4), uid.N(5), uid.N(6), uid.N(7)
	for i, x := range []uid.ID{a, b, c} {
		exec(`INSERT INTO account (id, kind, email, name, created_at, modified_at) VALUES (?, 'adult', ?, 'x', 0, 0)`, x, fmt.Sprintf("%d@example.test", i))
	}
	exec(`INSERT INTO household (id, name, adult_id, created_at, modified_at) VALUES (?, 'Home', ?, 0, 0)`, h, a)
	for i, x := range []uid.ID{a, b, c} {
		exec(`INSERT INTO device (id, token_hash, name, platform, account_id, household_id, created_at, modified_at) VALUES (?, ?, 'D', 'web', ?, ?, 0, 0)`,
			uid.N(10+i), fmt.Sprint(i), x, h)
	}
	exec(`INSERT INTO library (id, name, kind, created_at, modified_at) VALUES (?, 'Movies', 'movies', 0, 0)`, lib)
	exec(`INSERT INTO item (id, library_id, kind, parsed_title, added_at, created_at, modified_at) VALUES (?, ?, 'movie', 'Heat', 0, 0, 0)`, it, lib)
	exec(`INSERT INTO watch_together (id, household_id, item_id, position_at, opened_at, join_by, created_at, modified_at)
		VALUES (?, ?, ?, 1, 1, 300001, 1, 1)`, w, h, it)
	exec(`INSERT INTO watch_together_member (watch_together_id, account_id, device_id, role, joined_at, last_seen_at)
		VALUES (?, ?, ?, 'host', 1, 8), (?, ?, ?, 'guest', 2, 9)`, w, a, uid.N(10), w, b, uid.N(11))
	if err := db.Migrate(d); err != nil {
		t.Fatal(err)
	}
	rows, err := d.Query(`SELECT hex(account_id) || ':' || hex(device_id) || ':' || joined_at || ':' || last_seen_at
		FROM watch_together_member ORDER BY joined_at`)
	got, err := db.Collect(rows, err, db.Column[string])
	devA, devB := uid.N(10), uid.N(11)
	want := []string{fmt.Sprintf("%X:%X:1:8", a[:], devA[:]), fmt.Sprintf("%X:%X:2:9", b[:], devB[:])}
	if err != nil || !slices.Equal(got, want) {
		t.Fatalf("members %q %v, want %q", got, err, want)
	}
	exec(`INSERT INTO watch_together_member (watch_together_id, account_id, device_id, joined_at, last_seen_at) VALUES (?, ?, ?, 3, 3)`,
		w, c, uid.N(12))
	var gone, kept int
	if err := d.QueryRow(`SELECT (SELECT COUNT(*) FROM pragma_table_info('watch_together') WHERE name = 'join_by')
		+ (SELECT COUNT(*) FROM pragma_table_info('watch_together_member') WHERE name = 'role'),
		(SELECT COUNT(*) FROM watch_together WHERE started_at IS NULL AND ended_by IS NULL)`).Scan(&gone, &kept); err != nil || gone != 0 || kept != 1 {
		t.Fatalf("join_by and role left %d, unstarted %d: %v", gone, kept, err)
	}
}

// Migration 26 turns each kids' content mark into an audience: a channel
// for kids is everyone's, a title marked kids' content is kids', and one
// marked not kids' content is everyone's only where its rating alone would
// make it kids' content.
func TestMigrationTurnsKidsContentIntoAnAudience(t *testing.T) {
	d := open(t)
	if err := db.MigrateTo(d, 25); err != nil {
		t.Fatal(err)
	}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := d.Exec(q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	for i, kind := range []string{"movies", "tv", "youtube"} {
		exec(`INSERT INTO library (id, name, kind, created_at, modified_at) VALUES (?, ?, ?, 0, 0)`, uid.N(i+1), kind, kind)
	}
	n := 10
	add := func(lib int, kind, title, rating string, kids any) {
		n++
		exec(`INSERT INTO item (id, library_id, kind, parsed_title, kids_content, added_at, created_at, modified_at)
			VALUES (?, ?, ?, ?, ?, 5, 6, 7)`, uid.N(n), uid.N(lib), kind, title, kids)
		if rating != "" {
			exec(`INSERT INTO item_metadata (item_id, source, provider, status, title, content_rating) VALUES (?, 'local', 'nfo', 'matched', ?, ?)`,
				uid.N(n), title, rating)
		}
	}
	add(1, "movie", "g", "G", nil)
	add(1, "movie", "g-not-kids", "G", 0)
	add(1, "movie", "pg-not-kids", "PG", 0)
	add(1, "movie", "r-kids", "R", 1)
	add(1, "movie", "unrated-kids", "", 1)
	add(1, "movie", "unrated-not-kids", "", 0)
	add(2, "show", "tvy7-not-kids", "TV-Y7", 0)
	add(2, "show", "tvma-not-kids", "TV-MA", 0)
	add(2, "show", "tv14-kids", "TV-14", 1)
	add(3, "channel", "for-kids", "", 1)
	add(3, "channel", "not-for-kids", "", 0)
	add(3, "channel", "unset", "", nil)
	before := itemRows(t, d, "kids_content")

	if err := db.MigrateTo(d, 26); err != nil {
		t.Fatal(err)
	}
	rows, err := d.Query(`SELECT parsed_title || '=' || COALESCE(audience, '-') FROM item ORDER BY id`)
	got, err := db.Collect(rows, err, db.Column[string])
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"g=-", "g-not-kids=everyone", "pg-not-kids=-", "r-kids=kids", "unrated-kids=kids", "unrated-not-kids=-",
		"tvy7-not-kids=everyone", "tvma-not-kids=-", "tv14-kids=kids", "for-kids=everyone", "not-for-kids=-", "unset=-"}
	if !slices.Equal(got, want) {
		t.Errorf("audiences\n%q\nwant\n%q", got, want)
	}
	if after := itemRows(t, d, "audience"); !slices.Equal(after, before) {
		t.Errorf("other columns changed\n%q\nwas\n%q", after, before)
	}
	if _, err := d.Exec(`UPDATE item SET audience = 'teens'`); err == nil {
		t.Error("an audience outside the three is allowed")
	}
}

// The migration fills account_visible with every pair of a profile and an
// account it may see, from the people, friendships, requests and offers
// already there.
func TestMigrationPairsEachProfileWithWhomItSees(t *testing.T) {
	d := open(t)
	if err := db.MigrateTo(d, 27); err != nil {
		t.Fatal(err)
	}
	// Household 1 has adult A, kid K and pending adult P; household 2 adult B,
	// revoked adult R and kid L; household 3 adult C. A is friends with B and
	// R; C asks A to be friends; B offers A the kid L.
	const a, k, p, b, r, l, c = 1, 2, 3, 4, 5, 7, 6
	for _, q := range []struct {
		q    string
		args []any
	}{
		{`INSERT INTO account (id, kind, email, name, password_hash, revoked_at, created_at, modified_at) VALUES
			(?, 'adult', 'a@example.test', 'A', 'h', NULL, 0, 0), (?, 'adult', 'p@example.test', 'P', NULL, NULL, 0, 0),
			(?, 'adult', 'b@example.test', 'B', 'h', NULL, 0, 0), (?, 'adult', 'r@example.test', 'R', 'h', 5, 0, 0),
			(?, 'adult', 'c@example.test', 'C', 'h', NULL, 0, 0)`, []any{uid.N(a), uid.N(p), uid.N(b), uid.N(r), uid.N(c)}},
		{`INSERT INTO household (id, name, adult_id, created_at, modified_at) VALUES (?, 'One', ?, 0, 0), (?, 'Two', ?, 0, 0), (?, 'Three', ?, 0, 0)`,
			[]any{uid.N(1), uid.N(a), uid.N(2), uid.N(b), uid.N(3), uid.N(c)}},
		{`UPDATE account SET household_id = CASE WHEN id IN (?, ?) THEN ? WHEN id IN (?, ?) THEN ? ELSE ? END`,
			[]any{uid.N(a), uid.N(p), uid.N(1), uid.N(b), uid.N(r), uid.N(2), uid.N(3)}},
		{`INSERT INTO account (id, kind, name, household_id, created_at, modified_at) VALUES (?, 'kid', 'K', ?, 0, 0), (?, 'kid', 'L', ?, 0, 0)`,
			[]any{uid.N(k), uid.N(1), uid.N(l), uid.N(2)}},
		{`INSERT INTO friendship (a_id, b_id, created_at) VALUES (?, ?, 0), (?, ?, 0)`, []any{uid.N(a), uid.N(b), uid.N(a), uid.N(r)}},
		{`INSERT INTO friend_request (id, from_id, email, expires_at, created_at, modified_at) VALUES (?, ?, 'A@example.test', 9, 0, 0)`,
			[]any{uid.N(1), uid.N(c)}},
		{`INSERT INTO profile_offer (id, profile_id, household_id, from_id, email, expires_at, created_at, modified_at)
			VALUES (?, ?, ?, ?, 'a@example.test', 9, 0, 0)`, []any{uid.N(1), uid.N(l), uid.N(2), uid.N(b)}},
	} {
		if _, err := d.Exec(q.q, q.args...); err != nil {
			t.Fatalf("%s: %v", q.q, err)
		}
	}
	if err := db.MigrateTo(d, 28); err != nil {
		t.Fatal(err)
	}
	rows, err := d.Query(`SELECT profile_id, account_id FROM account_visible`)
	type pair struct{ p, a uid.ID }
	got, err := db.Collect(rows, err, func(s db.Scanner) (pair, error) {
		var v pair
		return v, s.Scan(&v.p, &v.a)
	})
	if err != nil {
		t.Fatal(err)
	}
	var have []string
	for _, v := range got {
		have = append(have, fmt.Sprintf("%d>%d", v.p[15], v.a[15]))
	}
	slices.Sort(have)
	want := []string{"1>2", "2>1", "3>1", "3>2", "1>4", "4>1", "5>1", "4>7", "7>4", "5>4", "5>7", "1>6", "1>7"}
	slices.Sort(want)
	if !slices.Equal(have, want) {
		t.Errorf("account_visible %v, want %v", have, want)
	}
}

func TestMigrationUnpairsWhomAProfileDeclined(t *testing.T) {
	d := open(t)
	if err := db.MigrateTo(d, 37); err != nil {
		t.Fatal(err)
	}
	// A of household 11 is friends with B of 12. C asked A to be friends
	// and B offered A the kid L, and A declined both.
	id := func(n byte) []byte { return append(make([]byte, 15), n) }
	exec(t, d, `INSERT INTO account (id, kind, email, name, password_hash, created_at, modified_at) VALUES
		(?, 'adult', 'a@example.test', 'A', 'h', 0, 0), (?, 'adult', 'b@example.test', 'B', 'h', 0, 0),
		(?, 'adult', 'c@example.test', 'C', 'h', 0, 0)`, id(1), id(2), id(3))
	exec(t, d, `INSERT INTO household (id, name, adult_id, created_at, modified_at) VALUES (?, 'One', ?, 0, 0), (?, 'Two', ?, 0, 0),
		(?, 'Three', ?, 0, 0)`, id(11), id(1), id(12), id(2), id(13), id(3))
	exec(t, d, `UPDATE account SET household_id = CASE id WHEN ? THEN ? WHEN ? THEN ? ELSE ? END`, id(1), id(11), id(2), id(12), id(13))
	exec(t, d, `INSERT INTO account (id, kind, name, household_id, created_at, modified_at) VALUES (?, 'kid', 'L', ?, 0, 0)`, id(4), id(12))
	exec(t, d, `INSERT INTO friendship (a_id, b_id, created_at) VALUES (?, ?, 0)`, id(1), id(2))
	exec(t, d, `INSERT INTO friend_request (id, from_id, email, expires_at, created_at, modified_at)
		VALUES (?, ?, 'a@example.test', 9, 0, 0)`, id(21), id(3))
	exec(t, d, `INSERT INTO profile_offer (id, profile_id, household_id, from_id, email, expires_at, created_at, modified_at)
		VALUES (?, ?, ?, ?, 'a@example.test', 9, 0, 0)`, id(22), id(4), id(12), id(2))
	exec(t, d, `INSERT INTO friend_request_decline (account_id, request_id, created_at) VALUES (?, ?, 0)`, id(1), id(21))
	exec(t, d, `INSERT INTO profile_offer_decline (account_id, offer_id, created_at) VALUES (?, ?, 0)`, id(1), id(22))
	if err := db.MigrateTo(d, 38); err != nil {
		t.Fatal(err)
	}
	seen := strings1(t, d, `SELECT hex(substr(account_id, 16)) FROM account_visible WHERE profile_id = ? ORDER BY 1`, id(1))
	if !slices.Equal(seen, []string{"02"}) {
		t.Errorf("A sees %v, want only B", seen)
	}
}

func TestMigrationLeavesEveryProfileLanguageBlank(t *testing.T) {
	d := open(t)
	if err := db.MigrateTo(d, 29); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(`INSERT INTO account (id, kind, email, name, created_at, modified_at) VALUES (?, 'adult', 'a@x', 'A', 1, 1)`,
		uid.N(1)); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateTo(d, 30); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := d.QueryRow(`SELECT count(*) FROM account WHERE audio_language IS NULL AND subtitle_language IS NULL`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("%d %v, want 1 blank", n, err)
	}
	for _, col := range []string{"audio_language", "subtitle_language"} {
		if _, err := d.Exec(`UPDATE account SET ` + col + ` = ''`); err == nil { //nolint:gosec // fixed strings
			t.Errorf("%s = '' is allowed", col)
		}
		if _, err := d.Exec(`UPDATE account SET ` + col + ` = 'fra'`); err != nil { //nolint:gosec // fixed strings
			t.Errorf("%s = fra: %v", col, err)
		}
	}
}

// The log's level CHECK admits troubleshooting; rows, the entries that
// refer to them, and the indexes survive the rebuild.
func TestMigrateLogLevelKeepsTheLog(t *testing.T) {
	d, err := db.Open(filepath.Join(t.TempDir(), "rabbit-ears.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	if err := db.MigrateTo(d, 31); err != nil {
		t.Fatal(err)
	}
	id := func(n byte) []byte { return append(make([]byte, 15), n) }
	exec(t, d, `INSERT INTO log_entry (id, at, level, source, message, session_id, ffmpeg_command, created_at, modified_at)
		VALUES (?, 1, 'warn', 'scan', 'm1', ?, 'ffmpeg -i x', 2, 3)`, id(1), id(9))
	exec(t, d, `INSERT INTO log_entry (id, at, level, source, message, created_at, modified_at) VALUES (?, 4, 'error', 'client', 'm2', 5, 6)`, id(2))
	exec(t, d, `INSERT INTO client_log_entry (log_entry_id, platform, app_version, os_version, context) VALUES (?, 'ios', '1', 'iOS', 'home')`, id(2))
	exec(t, d, `INSERT INTO log_part (log_entry_id, ordinal, text) VALUES (?, 0, 'm1')`, id(1))
	if err := db.Migrate(d); err != nil {
		t.Fatal(err)
	}
	got := strings1(t, d, `SELECT lower(hex(id)) || ' ' || at || ' ' || level || ' ' || source || ' ' || message || ' ' ||
		COALESCE(NULLIF(lower(hex(session_id)), ''), '-') || ' ' || COALESCE(ffmpeg_command, '-') || ' ' || created_at || ' ' || modified_at
		FROM log_entry ORDER BY at`)
	want := []string{"00000000000000000000000000000001 1 warn scan m1 00000000000000000000000000000009 ffmpeg -i x 2 3",
		"00000000000000000000000000000002 4 error client m2 - - 5 6"}
	if !slices.Equal(got, want) {
		t.Fatalf("%q, want %q", got, want)
	}
	if n := strings1(t, d, `SELECT (SELECT COUNT(*) FROM client_log_entry) || (SELECT COUNT(*) FROM log_part)`); n[0] != "11" {
		t.Errorf("children: %v", n)
	}
	if idx := strings1(t, d, `SELECT name FROM pragma_index_list('log_entry') WHERE name LIKE 'log_entry_%' ORDER BY name`); !slices.Equal(idx, []string{"log_entry_at", "log_entry_source"}) {
		t.Errorf("indexes: %v", idx)
	}
	exec(t, d, `INSERT INTO log_entry (id, at, level, source, message, created_at, modified_at) VALUES (?, 7, 'troubleshooting', 'client', 'm3', 8, 9)`, id(3))
	if _, err := d.Exec(`INSERT INTO log_entry (id, at, level, source, message, created_at, modified_at) VALUES (?, 7, 'trace', 'client', 'm4', 8, 9)`, id(4)); err == nil {
		t.Error("an unknown level is stored")
	}
}

// A playlist's kind admits youtube; its rows, its shares, stations and
// entries, the indexes and the smart trigger survive the rebuild.
func TestMigrateYouTubePlaylistsKeepsThePlaylists(t *testing.T) {
	d, err := db.Open(filepath.Join(t.TempDir(), "rabbit-ears.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	if err := db.MigrateTo(d, 33); err != nil {
		t.Fatal(err)
	}
	id := func(n byte) []byte { return append(make([]byte, 15), n) }
	exec(t, d, `INSERT INTO account (id, kind, email, name, created_at, modified_at) VALUES (?, 'adult', 'a@x', 'A', 1, 1), (?, 'adult', 'b@x', 'B', 1, 1)`, id(1), id(2))
	exec(t, d, `INSERT INTO playlist (id, account_id, name, kind, created_at, modified_at) VALUES (?, ?, 'Films', 'movies', 5, 6)`, id(10), id(1))
	exec(t, d, `INSERT INTO playlist_share (playlist_id, account_id, access, created_at) VALUES (?, ?, 'read', 7)`, id(10), id(2))
	exec(t, d, `INSERT INTO station (id, account_id, playlist_id, name, visibility, created_at, modified_at) VALUES (?, ?, ?, 'On', 'private', 8, 9)`,
		id(20), id(1), id(10))
	if _, err := d.Exec(`INSERT INTO playlist (id, account_id, name, kind, created_at, modified_at) VALUES (?, ?, 'Tube', 'youtube', 1, 1)`, id(11), id(1)); err == nil {
		t.Fatal("youtube was a playlist kind before the migration")
	}
	if err := db.Migrate(d); err != nil {
		t.Fatal(err)
	}
	if got := strings1(t, d, `SELECT name || ' ' || kind || ' ' || created_at || ' ' || modified_at FROM playlist`); !slices.Equal(got, []string{"Films movies 5 6"}) {
		t.Errorf("playlists %q", got)
	}
	if n := strings1(t, d, `SELECT (SELECT COUNT(*) FROM playlist_share) || (SELECT COUNT(*) FROM station)`); n[0] != "11" {
		t.Errorf("children: %v", n)
	}
	exec(t, d, `INSERT INTO playlist (id, account_id, name, kind, created_at, modified_at) VALUES (?, ?, 'Tube', 'youtube', 1, 1)`, id(11), id(1))
	if _, err := d.Exec(`INSERT INTO playlist (id, account_id, name, kind, created_at, modified_at) VALUES (?, ?, 'Odd', 'podcasts', 1, 1)`, id(12), id(1)); err == nil {
		t.Error("an unknown kind is stored")
	}
	if idx := strings1(t, d, `SELECT name FROM pragma_index_list('playlist') WHERE name LIKE 'playlist_%' ORDER BY name`); !slices.Equal(idx, []string{"playlist_account", "playlist_sync"}) {
		t.Errorf("indexes: %v", idx)
	}
	exec(t, d, `INSERT INTO task (id, kind, name, interval_seconds, next_run_at, created_at, modified_at) VALUES (?, 'smart', 'Smart lists', 60, 99, 0, 0)`, id(30))
	exec(t, d, `UPDATE playlist SET account_id = ? WHERE id = ?`, id(2), id(10))
	if got := strings1(t, d, `SELECT next_run_at FROM task WHERE kind = 'smart'`); got[0] != "0" {
		t.Errorf("a playlist moving owner does not wake the smart task: %v", got)
	}
}

// Each evidence row's countries move to one row each, in their order; a
// row without any gets none, and the column goes.
func TestMigrateSplitsEvidenceCountries(t *testing.T) {
	d := open(t)
	if err := db.MigrateTo(d, 35); err != nil {
		t.Fatal(err)
	}
	id := func(n byte) []byte { return append(make([]byte, 15), n) }
	exec(t, d, `INSERT INTO library (id, name, kind, created_at, modified_at) VALUES (?, 'Shows', 'tv', 0, 0)`, id(1))
	exec(t, d, `INSERT INTO identity_review (id, library_id, path, reason, raised_at, created_at, modified_at)
		VALUES (?, ?, '/tv/x', 'tied_candidates', 0, 0, 0)`, id(2), id(1))
	for i, c := range []any{nil, "GB", "US,GB,CA", ""} {
		exec(t, d, `INSERT INTO identity_evidence (id, review_id, position, role, country, created_at, modified_at)
			VALUES (?, ?, ?, 'candidate', ?, 0, 0)`, id(byte(10+i)), id(2), i, c)
	}
	if err := db.MigrateTo(d, 36); err != nil {
		t.Fatal(err)
	}
	got := strings1(t, d, `SELECT e.position || ' ' || COALESCE(group_concat(c.position || c.country, ',' ORDER BY c.position), '-')
		FROM identity_evidence e LEFT JOIN identity_evidence_country c ON c.identity_evidence_id = e.id GROUP BY e.id ORDER BY e.position`)
	if want := []string{"0 -", "1 0GB", "2 0US,1GB,2CA", "3 -"}; !slices.Equal(got, want) {
		t.Errorf("countries %q, want %q", got, want)
	}
	if n := strings1(t, d, `SELECT COUNT(*) FROM pragma_table_info('identity_evidence') WHERE name = 'country'`); n[0] != "0" {
		t.Error("identity_evidence.country is still there")
	}
	exec(t, d, `DELETE FROM identity_review`)
	if n := strings1(t, d, `SELECT COUNT(*) FROM identity_evidence_country`); n[0] != "0" {
		t.Errorf("%s countries outlive their evidence", n[0])
	}
}

// Action UUIDs of every version become their 16 bytes, which spell the
// same UUID again.
func TestMigrateStoresActionUUIDsAsBytes(t *testing.T) {
	d := open(t)
	if err := db.MigrateTo(d, 36); err != nil {
		t.Fatal(err)
	}
	id := func(n byte) []byte { return append(make([]byte, 15), n) }
	exec(t, d, `INSERT INTO account (id, kind, email, name, created_at, modified_at) VALUES (?, 'adult', 'a@x', 'A', 1, 1)`, id(1))
	exec(t, d, `INSERT INTO household (id, name, adult_id, created_at, modified_at) VALUES (?, 'H', ?, 1, 1)`, id(2), id(1))
	exec(t, d, `INSERT INTO device (id, token_hash, name, platform, account_id, household_id, created_at, modified_at)
		VALUES (?, 't', 'D', 'web', ?, ?, 1, 1)`, id(3), id(1), id(2))
	uuids := []string{"c232ab00-9414-11ec-b3c8-9f6bdeced846", "5f0b2c1e-8d3a-4b7e-9c2f-1a2b3c4d5e6f", "019b1f2e-7a4c-7d3e-8f1a-2b3c4d5e6f70"}
	for i, u := range uuids {
		exec(t, d, `INSERT INTO sync_action (device_id, uuid, result, code, processed_at) VALUES (?, ?, 'rejected', 'not_found', ?)`, id(3), u, i)
	}
	if err := db.MigrateTo(d, 37); err != nil {
		t.Fatal(err)
	}
	got := strings1(t, d, `SELECT lower(substr(hex(uuid), 1, 8) || '-' || substr(hex(uuid), 9, 4) || '-' || substr(hex(uuid), 13, 4) || '-' ||
		substr(hex(uuid), 17, 4) || '-' || substr(hex(uuid), 21)) || ' ' || typeof(uuid) || ' ' || result || ' ' || code
		FROM sync_action WHERE device_id = ? ORDER BY processed_at`, id(3))
	var want []string
	for _, u := range uuids {
		want = append(want, u+" blob rejected not_found")
	}
	if !slices.Equal(got, want) {
		t.Errorf("actions %q, want %q", got, want)
	}
	if idx := strings1(t, d, `SELECT name FROM pragma_index_list('sync_action') WHERE origin = 'c'`); !slices.Equal(idx, []string{"sync_action_processed"}) {
		t.Errorf("indexes: %v", idx)
	}
	if _, err := d.Exec(`INSERT INTO sync_action (device_id, uuid, result, processed_at) VALUES (?, ?, 'accepted', 0)`, id(3), uuids[0]); err == nil {
		t.Error("a UUID's text is stored")
	}
	exec(t, d, `DELETE FROM device`)
	if n := strings1(t, d, `SELECT COUNT(*) FROM sync_action`); n[0] != "0" {
		t.Errorf("%s actions outlive their device", n[0])
	}
}
