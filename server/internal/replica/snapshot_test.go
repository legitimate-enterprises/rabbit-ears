package replica_test

import (
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/rabbitears-media/server/server/internal/account"
	"github.com/rabbitears-media/server/server/internal/db/dbtest"
	"github.com/rabbitears-media/server/server/internal/item"
	"github.com/rabbitears-media/server/server/internal/replica"
	"github.com/rabbitears-media/server/server/internal/serverinfo"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// elsewhere adds household 202 beside fixture's 201, with something of its
// own in every table a household's scope limits, a server station 201 sees,
// and a device in each. 201's stations are seen apart by its kids and its
// adult hiding kids' content.
const elsewhere = `
INSERT INTO account (id, kind, email, name, password_hash, created_at, modified_at) VALUES (uid(111), 'adult', 'zed@example.test', 'Zed', 'zed-hash', 0, 0);
INSERT INTO household (id, name, adult_id, created_at, modified_at) VALUES (uid(202), 'Away', uid(111), 0, 0);
UPDATE account SET household_id = uid(202) WHERE id = uid(111);
INSERT INTO account (id, kind, name, household_id, pin_hash, created_at, modified_at) VALUES (uid(112), 'kid', 'Yan', uid(202), 'yan-pin', 0, 0);
UPDATE account SET email = 'ada@example.test', password_hash = 'ada-hash' WHERE id = uid(101);
INSERT INTO genre (id, name, created_at, modified_at) VALUES (uid(1), 'Drama', 0, 0);
INSERT INTO item_genre (item_id, genre_id, source) VALUES (uid(1), uid(1), 'local');
INSERT INTO person (id, name, created_at, modified_at) VALUES (uid(1), 'Pat', 0, 0);
INSERT INTO credit (id, item_id, person_id, kind, character, position, created_at, modified_at) VALUES (uid(1), uid(1), uid(1), 'cast', 'Lead', 0, 0, 0);
INSERT INTO playlist_share (playlist_id, account_id, access, created_at) VALUES (uid(501), uid(104), 'read', 0);
INSERT INTO watch_state (account_id, item_id, position_ms, changed_at) VALUES (uid(112), uid(1), 5, 0), (uid(103), uid(2), 7, 0);
INSERT INTO account_allow (account_id, item_id) VALUES (uid(112), uid(3));
INSERT INTO playlist (id, account_id, name, kind, created_at, modified_at) VALUES (uid(511), uid(111), 'Private', 'movies', 0, 0);
INSERT INTO playlist_entry (id, playlist_id, item_id, rank, added_at, created_at, modified_at) VALUES (uid(621), uid(511), uid(1), 'a0', 0, 0, 0);
INSERT INTO station (id, account_id, playlist_id, name, visibility, created_at, modified_at) VALUES
  (uid(701), uid(111), uid(511), 'Theirs', 'private', 0, 0), (uid(702), uid(101), uid(501), 'Ours', 'private', 0, 0);
INSERT INTO station_day (station_id, weekday) VALUES (uid(701), 1), (uid(702), 1);
INSERT INTO playlist (id, account_id, name, kind, station_owned, created_at, modified_at) VALUES
  (uid(512), uid(111), 'Wide', 'movies', 1, 0, 0), (uid(513), uid(102), 'Small', 'movies', 0, 0, 0), (uid(514), uid(101), 'Blank', 'movies', 1, 0, 0);
INSERT INTO playlist_entry (id, playlist_id, item_id, rank, added_at, created_at, modified_at) VALUES
  (uid(622), uid(512), uid(1), 'a0', 0, 0, 0), (uid(623), uid(512), uid(2), 'a1', 0, 0, 0), (uid(624), uid(513), uid(7), 'a0', 0, 0, 0);
INSERT INTO station (id, account_id, playlist_id, name, visibility, created_at, modified_at) VALUES
  (uid(703), uid(111), uid(512), 'Wide', 'server', 0, 0), (uid(704), uid(102), uid(513), 'Small', 'household', 0, 0),
  (uid(705), uid(111), uid(511), 'Near', 'household', 0, 0), (uid(706), uid(101), uid(514), 'Blank', 'server', 0, 0);
INSERT INTO station_day (station_id, weekday) VALUES (uid(703), 2);
INSERT INTO station_time (id, station_id, from_minute, to_minute, created_at, modified_at) VALUES (uid(721), uid(703), 60, 120, 0, 0);
INSERT INTO station_program (id, station_id, item_id, edition_id, entry_id, loop, position, starts_at, ends_at, created_at, modified_at) VALUES
  (uid(731), uid(703), uid(1), uid(9), uid(622), 0, 0, 0, 1000, 0, 0);
INSERT INTO station_loop (station_id, position, entry_id, item_id) VALUES (uid(703), 0, uid(622), uid(1));
INSERT INTO cover (id, station_id, item_id, created_at, modified_at) VALUES (uid(741), uid(703), uid(1), 0, 0);
INSERT INTO playlist (id, account_id, name, kind, created_at, modified_at) VALUES (uid(515), uid(111), 'Lent', 'movies', 0, 0);
INSERT INTO device (id, token_hash, name, platform, account_id, household_id, created_at, modified_at) VALUES
  (uid(1), 'tok-here', 'Here', 'ios', uid(101), uid(201), 0, 0), (uid(2), 'tok-there', 'There', 'ios', uid(111), uid(202), 0, 0);
INSERT INTO download (id, device_id, account_id, item_id, media_file_id, quality, created_at, modified_at) VALUES
  (uid(801), uid(1), uid(103), uid(1), uid(1), 'original', 0, 0), (uid(802), uid(2), uid(112), uid(1), uid(1), 'original', 0, 0);
`

// syncOf is d's replica service, its snapshots kept for the test.
func syncOf(t *testing.T, d *sql.DB) *replica.Sync {
	t.Helper()
	s := replica.New(d)
	s.Dir = t.TempDir()
	return s
}

// snapshotOf builds household's snapshot and opens it.
func snapshotOf(t *testing.T, s *replica.Sync, household uid.ID) (*sql.DB, replica.File) {
	t.Helper()
	f, err := s.Snapshot(context.Background(), household)
	if err != nil {
		t.Fatal(err)
	}
	_ = f.Close()
	r, err := sql.Open("sqlite", "file:"+f.Path+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = r.Close() })
	return r, f
}

func twoHouseholds(t *testing.T) *sql.DB {
	t.Helper()
	d := dbtest.OpenPreferLocal(t)
	mustExec(t, d, fixture)
	mustExec(t, d, washed)
	mustExec(t, d, skips)
	mustExec(t, d, elsewhere)
	mustExec(t, d, collected)
	return d
}

func count(t *testing.T, d *sql.DB, q string, args ...any) int64 {
	t.Helper()
	var n int64
	if err := d.QueryRow(q, args...).Scan(&n); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
	return n
}

func TestSnapshotHoldsTheHouseholdAndNoOther(t *testing.T) {
	d := twoHouseholds(t)
	mustExec(t, d, `UPDATE occasion SET active = 0 WHERE name = 'Hanukkah'`)
	mustExec(t, d, `INSERT INTO occasion_item (occasion_id, item_id) VALUES (x'0000000000007000900000000000000f', uid(3))`)
	r, f := snapshotOf(t, syncOf(t, d), uid.N(201))
	v, _ := clock(t, d)
	if f.Version != v {
		t.Errorf("snapshot at %d, clock %d", f.Version, v)
	}
	if got := rowsOf(t, r, `SELECT schema, version, household_id FROM replica_meta`); !slices.Equal(got, []string{row(1, v, uid.N(201))}) {
		t.Errorf("replica_meta %v", got)
	}
	for q, want := range map[string]int64{
		`SELECT count(*) FROM account WHERE id IN (uid(111), uid(112))`:      0,
		`SELECT count(*) FROM account_card WHERE id IN (uid(111), uid(112))`: 0,
		`SELECT count(*) FROM household WHERE id = uid(202)`:                 0,
		`SELECT count(*) FROM watch_state WHERE account_id = uid(112)`:       0,
		`SELECT count(*) FROM account_allow WHERE account_id = uid(112)`:     0,
		`SELECT count(*) FROM playlist WHERE id = uid(511)`:                  0,
		`SELECT count(*) FROM playlist_entry WHERE id = uid(621)`:            0,
		`SELECT count(*) FROM station WHERE id = uid(701)`:                   0,
		`SELECT count(*) FROM station_day WHERE station_id = uid(701)`:       0,
		`SELECT count(*) FROM download WHERE device_id = uid(2)`:             0,
		`SELECT count(*) FROM station WHERE id = uid(705)`:                   0,
		`SELECT count(*) FROM playlist_share WHERE playlist_id = uid(512)`:   0,
		// Another household's server station brings what shows and plays
		// it, and nothing more of its owner.
		// Its owner is a stranger to the household.
		`SELECT count(*) FROM station WHERE id = uid(703) AND owner_id IS NULL AND owner_household_id IS NULL
			AND account_id = x'00000000000070008000000000000000' AND household_id = x'00000000000070008000000000000000'`: 1,
		`SELECT count(*) FROM playlist WHERE id = uid(512)`:                       1,
		`SELECT count(*) FROM playlist_entry WHERE playlist_id = uid(512)`:        3,
		`SELECT count(*) FROM station_day WHERE station_id = uid(703)`:            1,
		`SELECT count(*) FROM station_time WHERE station_id = uid(703)`:           1,
		`SELECT count(*) FROM station_program WHERE station_id = uid(703)`:        1,
		`SELECT count(*) FROM station_loop WHERE station_id = uid(703)`:           1,
		`SELECT count(*) FROM cover WHERE station_id = uid(703)`:                  1,
		`SELECT count(*) FROM collection WHERE id = uid(403)`:                     1,
		`SELECT count(*) FROM collection_movie WHERE collection_id = uid(403)`:    2,
		`SELECT count(*) FROM playlist WHERE id = uid(515)`:                       0,
		`SELECT count(*) FROM station WHERE id IN (uid(702), uid(704), uid(706))`: 3,
		`SELECT count(*) FROM account`:                                            7,
		`SELECT count(*) FROM household WHERE id = uid(201)`:                      1,
		`SELECT count(*) FROM watch_state WHERE account_id = uid(103)`:            1,
		`SELECT count(*) FROM collection WHERE id = uid(401)`:                     1,
		`SELECT count(*) FROM playlist WHERE id IN (uid(501), uid(502))`:          2,
		`SELECT count(*) FROM station_day WHERE station_id = uid(702)`:            1,
		`SELECT count(*) FROM download WHERE device_id = uid(1)`:                  1,
		`SELECT count(*) FROM item`:                                               count(t, d, `SELECT count(*) FROM item`),
		`SELECT count(*) FROM account WHERE has_pin`:                              2,
		`SELECT count(*) FROM genre WHERE name = 'DRAMA'`:                         1,
		`SELECT count(*) FROM occasion WHERE name = 'snow'`:                       1,
		`SELECT count(*) FROM occasion WHERE name = 'Snow' AND wash_strength = 300 AND wash_brightness = 30 AND wash_sharpness = 20
			AND wash_reach = 140`: 1,
		`SELECT count(*) FROM occasion WHERE name = 'Sun' AND wash_strength = 200 AND wash_brightness = 15 AND wash_sharpness = 0
			AND wash_reach = 100`: 1,
		`SELECT count(*) FROM account WHERE name = 'Cy' AND skip_forward_seconds = 30 AND skip_back_seconds = 20`: 1,
		`SELECT count(*) FROM account WHERE name = 'Cy' AND audio_language = 'fra' AND subtitle_language = 'eng'`: 1,
		`SELECT count(*) FROM account WHERE audio_language IS NULL AND subtitle_language IS NULL`:                 6,
		`SELECT count(*) FROM account WHERE skip_forward_seconds = 10 AND skip_back_seconds = 10`:                 6,
		`SELECT count(*) FROM item_genre WHERE source = 'local'`:                                                  1,
		// Only active occasions, and only what is theirs.
		`SELECT count(*) FROM occasion WHERE name = 'Hanukkah'`:                                         0,
		`SELECT count(*) FROM occasion_keyword WHERE occasion_id = x'0000000000007000900000000000000f'`: 0,
		`SELECT count(*) FROM occasion_item WHERE occasion_id = x'0000000000007000900000000000000f'`:    0,
		`SELECT count(*) FROM occasion_phrase WHERE occasion_id = x'0000000000007000900000000000000f'`:  0,
		`SELECT count(*) FROM occasion_member WHERE occasion_id = x'0000000000007000900000000000000f'`:  0,
		`SELECT count(*) FROM occasion`: 17,
		`SELECT count(*) FROM occasion_phrase WHERE occasion_id = x'00000000000070009000000000000001'`:           50,
		`SELECT count(*) FROM occasion WHERE holiday IS NULL AND month = 12 AND day = 25 AND name = 'Christmas'`: 1,
		// Each active occasion that moves names its dates' key as its holiday.
		`SELECT count(*) FROM occasion o JOIN holiday h ON h.key = o.holiday AND h.name = o.name WHERE o.month IS NULL`: 6,
		`SELECT count(*) FROM holiday`: 6,
		`SELECT count(*) FROM holiday WHERE key = '0000000000007000900000000000000f'`:                                               0,
		`SELECT count(*) FROM holiday_date WHERE key = '0000000000007000900000000000000f'`:                                          0,
		`SELECT count(*) FROM holiday_date`:                                                                                         66,
		`SELECT count(*) FROM holiday_date d JOIN occasion o ON o.holiday = d.key WHERE o.name = 'Easter' AND d.day = '2027-03-28'`: 1,
		`SELECT count(*) FROM holiday_color c JOIN occasion o ON o.holiday = c.key
			WHERE o.name = 'Easter' AND c.position = 0 AND c.color = o.color1`: 1,
		`SELECT count(*) FROM holiday_color`: 18,
	} {
		if got := count(t, r, q); got != want {
			t.Errorf("%s = %d, want %d", q, got, want)
		}
	}
}

// Nothing secret, no path on the server and no image's bytes reach a
// snapshot: by column name across every table and view, and by value.
func TestSnapshotCarriesNoSecret(t *testing.T) {
	d := twoHouseholds(t)
	if _, err := serverinfo.New(d).Key(); err != nil {
		t.Fatal(err)
	}
	r, _ := snapshotOf(t, syncOf(t, d), uid.N(201))
	never := []string{"password_hash", "pin_hash", "pin_failures", "pin_locked_until", "token_hash", "poll_token_hash", "tmdb_key",
		"tls_key", "tls_certificate", "client_secret", "secret", "code", "path", "thumbnail_path", "dir", "jpeg", "probe_error", "fingerprint", "sync_version"}
	secrets := strs(t, d, `SELECT path FROM item WHERE path IS NOT NULL UNION SELECT path FROM media_file
		UNION SELECT password_hash FROM account WHERE password_hash IS NOT NULL UNION SELECT pin_hash FROM account WHERE pin_hash IS NOT NULL
		UNION SELECT token_hash FROM device`)
	if len(secrets) < 10 {
		t.Fatalf("the fixture has only %v to hide", secrets)
	}
	for _, name := range strs(t, r, `SELECT name FROM sqlite_schema WHERE type IN ('table', 'view')`) {
		cols := strs(t, r, `SELECT name FROM pragma_table_info(?)`, name)
		for _, c := range cols {
			if slices.Contains(never, c) {
				t.Errorf("%s.%s is in the snapshot", name, c)
			}
		}
		for _, v := range inOrder(t, r, `SELECT * FROM "`+name+`"`) {
			for _, part := range strings.Split(v, "|") {
				if slices.Contains(secrets, part) {
					t.Errorf("%s holds %q", name, part)
				}
			}
		}
	}
}

// A replica keeps no foreign key, CHECK nor UNIQUE constraint: diffs apply
// row by row in any order. It keeps the server's indexes on what it holds.
func TestSnapshotSchema(t *testing.T) {
	d := twoHouseholds(t)
	r, _ := snapshotOf(t, syncOf(t, d), uid.N(201))
	for _, tb := range replica.V1.Tables {
		q := strs(t, r, `SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?`, tb.Name)
		if len(q) != 1 {
			t.Errorf("no table %s", tb.Name)
			continue
		}
		for _, word := range []string{"REFERENCES", "CHECK", "UNIQUE"} {
			if strings.Contains(strings.ToUpper(q[0]), word) {
				t.Errorf("%s has %s: %s", tb.Name, word, q[0])
			}
		}
		var cols []string
		for _, c := range tb.Cols {
			cols = append(cols, c.Name)
		}
		if got := strs(t, r, `SELECT name FROM pragma_table_info(?) ORDER BY cid`, tb.Name); !slices.Equal(got, cols) {
			t.Errorf("%s columns %v, want %v", tb.Name, got, cols)
		}
		if got := strs(t, r, `SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk`, tb.Name); !slices.Equal(got, tb.Key) {
			t.Errorf("%s key %v, want %v", tb.Name, got, tb.Key)
		}
	}
	if got := strs(t, r, `SELECT name FROM pragma_index_list('playlist_entry') WHERE origin = 'c'`); !slices.Contains(got, "playlist_entry_order") {
		t.Errorf("playlist_entry indexes %v", got)
	}
	for _, name := range []string{"item_kind_title", "item_kind_sort", "person_name", "edition_tag"} {
		if count(t, r, `SELECT count(*) FROM sqlite_schema WHERE type = 'index' AND name = ?`, name) != 1 {
			t.Errorf("no index %s", name)
		}
	}
	if got := strs(t, r, `SELECT l.name FROM sqlite_schema s, pragma_index_list(s.name) l WHERE s.type = 'table' AND l."unique" AND l.origin != 'pk'`); len(got) > 0 {
		t.Errorf("unique indexes %v", got)
	}
	if got := strs(t, r, `PRAGMA journal_mode`); !slices.Equal(got, []string{"delete"}) {
		t.Errorf("journal mode %v", got)
	}
}

// A UNIQUE constraint's index has no SQL to copy, yet clients join on it:
// a file's tracks come by an index search, not a scan of every track.
func TestSnapshotFindsAFilesTracksByIndex(t *testing.T) {
	d := twoHouseholds(t)
	r, _ := snapshotOf(t, syncOf(t, d), uid.N(201))
	rows, err := r.Query(`EXPLAIN QUERY PLAN SELECT t.id FROM media_file f JOIN track t ON t.media_file_id = f.id WHERE f.id = ?`, uid.N(1))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	var plan []string
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		plan = append(plan, detail)
	}
	if !slices.ContainsFunc(plan, func(s string) bool {
		return strings.HasPrefix(s, "SEARCH t USING INDEX track_media_file_id_stream_index")
	}) {
		t.Errorf("plan %q", plan)
	}
}

// Every view a snapshot ships compiles there and answers rows.
func TestSnapshotViewsAnswer(t *testing.T) {
	d := twoHouseholds(t)
	r, _ := snapshotOf(t, syncOf(t, d), uid.N(201))
	views := strs(t, r, `SELECT name FROM sqlite_schema WHERE type = 'view'`)
	if len(views) < 15 {
		t.Fatalf("views %v", views)
	}
	for _, v := range views {
		if count(t, r, `SELECT count(*) FROM "`+v+`"`) == 0 {
			t.Errorf("view %s answers nothing", v)
		}
	}
}

// A snapshot is built once for a household while nothing it holds
// changes, whoever asks and however many at once; a change it holds makes
// the next ask build anew and drops the older file.
func TestSnapshotIsCachedUntilTheHouseholdChanges(t *testing.T) {
	d := twoHouseholds(t)
	s := syncOf(t, d)
	ctx := context.Background()
	files := make([]replica.File, 4)
	var wg sync.WaitGroup
	for i := range files {
		wg.Go(func() {
			f, err := s.Snapshot(ctx, uid.N(201))
			if err != nil {
				t.Error(err)
				return
			}
			_ = f.Close()
			files[i] = f
		})
	}
	wg.Wait()
	for _, f := range files[1:] {
		if f.Path != files[0].Path {
			t.Errorf("built %s and %s", files[0].Path, f.Path)
		}
	}
	first, err := os.ReadFile(files[0].Path)
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, d, `UPDATE watch_state SET position_ms = 99 WHERE account_id = uid(112)`)
	again, err := s.Snapshot(ctx, uid.N(201))
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(again.Path)
	_ = again.Close()
	if err != nil || again.Path != files[0].Path || !bytes.Equal(b, first) {
		t.Errorf("another household's write made %s (%v)", again.Path, err)
	}
	mustExec(t, d, `UPDATE watch_state SET position_ms = 99 WHERE account_id = uid(103)`)
	fresh, err := s.Snapshot(ctx, uid.N(201))
	if err != nil {
		t.Fatal(err)
	}
	_ = fresh.Close()
	if fresh.Path == files[0].Path || fresh.Version <= files[0].Version {
		t.Errorf("a change the household sees kept %s at %d", fresh.Path, fresh.Version)
	}
	if left, _ := filepath.Glob(filepath.Join(s.Dir, "*")); !slices.Equal(left, []string{fresh.Path}) {
		t.Errorf("cache holds %v", left)
	}
}

// Every id of a snapshot, and nothing else, is declared BLOB and holds an
// id's 16 bytes, so a client reads a declared BLOB as a UUID.
func TestSnapshotIdsAreBlobs(t *testing.T) {
	d := twoHouseholds(t)
	r, _ := snapshotOf(t, syncOf(t, d), uid.N(201))
	notIDs := []string{"tmdb_id", "provider_id", "keyword_id", "external_id"}
	for _, tb := range replica.V1.Tables {
		for _, c := range tb.Cols {
			// server_info's id is the constant 1, not an id.
			id := c.Name == "id" && tb.Name != "server_info" || c.Name == "created_by" || c.Name == "modified_by" ||
				strings.HasSuffix(c.Name, "_id") && !slices.Contains(notIDs, c.Name)
			if typ := strs(t, r, `SELECT type FROM pragma_table_info(?) WHERE name = ?`, tb.Name, c.Name); (typ[0] == "BLOB") != id {
				t.Errorf("%s.%s declared %s", tb.Name, c.Name, typ[0])
			}
			if n := count(t, r, `SELECT count(*) FROM "`+tb.Name+`" WHERE `+c.Name+` IS NOT NULL AND
				(typeof(`+c.Name+`) = 'blob' AND length(`+c.Name+`) = 16) != ?`, id); n > 0 {
				t.Errorf("%s.%s: %d values not as declared", tb.Name, c.Name, n)
			}
		}
	}
	if count(t, r, `SELECT count(*) FROM station WHERE typeof(household_id) = 'blob'`) == 0 {
		t.Error("no station carries its household's id")
	}
}

// A client that predates audience still finds every item column it shipped
// with, and reads the audience as the flag it knew: a channel for everyone
// or for kids as for kids, any other item for kids as kids' content and for
// everyone or adults as not, and one with no audience as unset. A change of
// audience sends the row with both.
func TestItemsKeepTheFlagClientsBeforeAudienceRead(t *testing.T) {
	d := twoHouseholds(t)
	mustExec(t, d, `UPDATE item SET audience = 'everyone' WHERE id = uid(54)`)
	mustExec(t, d, `UPDATE item SET audience = 'adults' WHERE id = uid(2)`)
	s := syncOf(t, d)
	r, _ := snapshotOf(t, s, uid.N(201))
	held := strs(t, r, `SELECT name FROM pragma_table_info('item')`)
	for _, c := range strings.Fields(`id library_id parent_id kind parsed_title parsed_year season_number episode_number disc_number
		track_number artist_id sort_title added_at kids_content explicit`) {
		if !slices.Contains(held, c) {
			t.Errorf("item has no %s", c)
		}
	}
	got := strs(t, r, `SELECT parsed_title || '=' || COALESCE(audience, '-') || '/' || COALESCE(kids_content, '-') FROM item
		WHERE id IN (uid(1), uid(2), uid(7), uid(8), uid(50), uid(52), uid(54)) ORDER BY id`)
	want := []string{"G Movie=-/-", "PG Movie=adults/0", "Unrated Kids=kids/1", "G Not Kids=everyone/0",
		"Kids Channel=kids/1", "Grown Channel=adults/-", "Plain Channel=everyone/1"}
	if !slices.Equal(got, want) {
		t.Errorf("items\n%q\nwant\n%q", got, want)
	}

	v, _ := clock(t, d)
	mustExec(t, d, `UPDATE item SET audience = 'kids' WHERE id = uid(1)`)
	next, _ := pass(t, s, uid.N(201), v, 10, nil)
	if len(next) != 1 || !strings.HasSuffix(next[0], " kids <nil> 1 kids]") {
		t.Errorf("after a change of audience %v", next)
	}
}

func shownAudienceCol(t *testing.T) replica.Col {
	t.Helper()
	for _, tb := range replica.V1.Tables {
		for _, c := range tb.Cols {
			if tb.Name == "item" && c.Name == "shown_audience" {
				return c
			}
		}
	}
	t.Fatal("item has no shown_audience")
	return replica.Col{}
}

// shown_audience is item.ShownAudience in SQL: over every kind, rating and
// mark it answers what the function does, and NULL where an item has none.
func TestShownAudienceSQLAgreesWithTheFunction(t *testing.T) {
	d := dbtest.Open(t)
	mustExec(t, d, `INSERT INTO library (id, name, kind, created_at, modified_at) VALUES (uid(1), 'L', 'movies', 0, 0)`)
	ratings := append(append([]string{"", "NR", "X"}, account.MovieRatings...), account.TVRatings...)
	type tc struct{ kind, rating, mark string }
	var cases []tc
	for _, kind := range []string{item.Movie, item.Show, item.Channel, "artist"} {
		for _, rating := range ratings {
			for _, mark := range []string{"", item.ForAdults, item.ForEveryone, item.ForKids} {
				cases = append(cases, tc{kind, rating, mark})
			}
		}
	}
	for i, c := range cases {
		mustExec(t, d, `INSERT INTO item (id, library_id, kind, parsed_title, audience, added_at, created_at, modified_at)
			VALUES (uid(?), uid(1), ?, ?, NULLIF(?, ''), 0, 0, 0)`, 100+i, c.kind, fmt.Sprint(i), c.mark)
		if c.rating != "" {
			mustExec(t, d, `INSERT INTO item_metadata (item_id, source, content_rating) VALUES (uid(?), 'local', ?)`, 100+i, c.rating)
		}
	}
	rows, err := d.Query(`SELECT parsed_title, ` + shownAudienceCol(t).Expr + ` FROM item`) //nolint:gosec // V1's own SQL
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	seen := 0
	for rows.Next() {
		var title string
		var got sql.NullString
		if err := rows.Scan(&title, &got); err != nil {
			t.Fatal(err)
		}
		var i int
		_, _ = fmt.Sscan(title, &i)
		c, want := cases[i], sql.NullString{}
		if c.kind == item.Movie || c.kind == item.Show || c.kind == item.Channel {
			want = sql.NullString{String: item.ShownAudience(c.kind, c.rating, c.mark), Valid: true}
		}
		if got != want {
			t.Errorf("%+v: SQL %v, Go %v", c, got, want)
		}
		seen++
	}
	if seen != len(cases) {
		t.Errorf("read %d of %d items", seen, len(cases))
	}
}

// The column reaches a snapshot, and an incremental pass re-sends the item
// when its audience, its rating or the metadata setting that picks the
// rating changes.
func TestShownAudienceReachesReplicas(t *testing.T) {
	d := twoHouseholds(t)
	mustExec(t, d, `UPDATE item SET audience = 'everyone' WHERE id = uid(54)`)
	mustExec(t, d, `UPDATE item SET audience = 'adults' WHERE id = uid(2)`)
	s := syncOf(t, d)
	r, _ := snapshotOf(t, s, uid.N(201))
	got := strs(t, r, `SELECT parsed_title || '=' || COALESCE(shown_audience, '-') FROM item
		WHERE id IN (uid(1), uid(2), uid(7), uid(8), uid(50), uid(52), uid(54)) ORDER BY id`)
	want := []string{"G Movie=kids", "PG Movie=adults", "Unrated Kids=kids", "G Not Kids=everyone",
		"Kids Channel=kids", "Grown Channel=adults", "Plain Channel=everyone"}
	if !slices.Equal(got, want) {
		t.Errorf("shown audiences\n%q\nwant\n%q", got, want)
	}
	if n := count(t, r, `SELECT count(*) FROM item WHERE kind NOT IN ('movie','show','channel') AND shown_audience IS NOT NULL`); n != 0 {
		t.Errorf("%d items of other kinds have a shown audience", n)
	}

	resent := func(change, suffix string) {
		t.Helper()
		v, _ := clock(t, d)
		mustExec(t, d, change)
		next, _ := pass(t, s, uid.N(201), v, 1000, nil)
		if !slices.ContainsFunc(next, func(g string) bool {
			return strings.HasPrefix(g, "item:["+u(1)+"]=") && strings.HasSuffix(g, suffix+"]")
		}) {
			t.Errorf("%s: item 1 not re-sent as %q in %v", change, suffix, next)
		}
	}
	resent(`UPDATE item SET audience = 'adults' WHERE id = uid(1)`, " adults")
	resent(`UPDATE item SET audience = NULL WHERE id = uid(1)`, " kids")
	resent(`UPDATE item_metadata SET content_rating = 'R' WHERE item_id = uid(1)`, " adults")
	resent(`UPDATE item_metadata SET content_rating = 'PG' WHERE item_id = uid(1)`, " everyone")
	resent(`DELETE FROM item_metadata WHERE item_id = uid(1)`, " adults")
	resent(`INSERT INTO item_metadata (item_id, source, content_rating) VALUES (uid(1), 'local', 'G')`, " kids")
	mustExec(t, d, `INSERT INTO server_info (id, name, created_at, modified_at) VALUES (1, 'S', 0, 0) ON CONFLICT DO NOTHING`)
	resent(`UPDATE server_info SET metadata_source = 'remote', metadata_mode = 'only'`, " adults")
}

// gunzipped reads the gzip file whole.
func gunzipped(t *testing.T, f replica.File) []byte {
	t.Helper()
	z, err := os.ReadFile(f.Path)
	if err != nil {
		t.Fatal(err)
	}
	zr, err := gzip.NewReader(bytes.NewReader(z))
	if err != nil {
		t.Fatal(err)
	}
	b, err := io.ReadAll(zr)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// The gzip of a snapshot is made once, beside the snapshot it compresses,
// and holds exactly its bytes.
func TestSnapshotGzipIsKeptBesideTheSnapshot(t *testing.T) {
	d := twoHouseholds(t)
	s := syncOf(t, d)
	ctx := context.Background()
	z, err := s.SnapshotGzip(ctx, uid.N(201))
	if err != nil {
		t.Fatal(err)
	}
	_ = z.Close()
	if !strings.HasSuffix(z.Path, ".sqlite.gz") {
		t.Fatalf("gzip at %s", z.Path)
	}
	plain, err := os.ReadFile(strings.TrimSuffix(z.Path, ".gz"))
	if err != nil {
		t.Fatal(err)
	}
	if got := gunzipped(t, z); !bytes.Equal(got, plain) {
		t.Errorf("gzip holds %d bytes of the snapshot's %d", len(got), len(plain))
	}
	before, err := os.Stat(z.Path)
	if err != nil {
		t.Fatal(err)
	}
	again, err := s.SnapshotGzip(ctx, uid.N(201))
	if err != nil {
		t.Fatal(err)
	}
	_ = again.Close()
	after, err := os.Stat(again.Path)
	if err != nil || again.Path != z.Path || !after.ModTime().Equal(before.ModTime()) || again.Version != z.Version {
		t.Errorf("a second ask made %s (%v)", again.Path, err)
	}
}

// A snapshot an older server built has no gzip: the first ask for one
// makes it, from that snapshot.
func TestSnapshotGzipIsMadeForASnapshotWithoutOne(t *testing.T) {
	d := twoHouseholds(t)
	s := syncOf(t, d)
	ctx := context.Background()
	f, err := s.Snapshot(ctx, uid.N(201))
	if err != nil {
		t.Fatal(err)
	}
	_ = f.Close()
	if _, err := os.Stat(f.Path + ".gz"); err == nil {
		t.Fatal("an identity ask made a gzip")
	}
	z, err := s.SnapshotGzip(ctx, uid.N(201))
	if err != nil {
		t.Fatal(err)
	}
	_ = z.Close()
	plain, err := os.ReadFile(f.Path)
	if err != nil {
		t.Fatal(err)
	}
	if z.Path != f.Path+".gz" || z.Version != f.Version || !bytes.Equal(gunzipped(t, z), plain) {
		t.Errorf("gzip %s at %d", z.Path, z.Version)
	}
}

// A rebuilt snapshot takes its gzip's place too, and a gzip left without
// its snapshot goes with the next build.
func TestSnapshotRebuildDropsTheOlderGzip(t *testing.T) {
	d := twoHouseholds(t)
	s := syncOf(t, d)
	ctx := context.Background()
	first, err := s.SnapshotGzip(ctx, uid.N(201))
	if err != nil {
		t.Fatal(err)
	}
	_ = first.Close()
	orphan := filepath.Join(s.Dir, fmt.Sprintf("h%s-s%d-v1.sqlite.gz", uid.N(201), replica.V1.Version))
	if err := os.WriteFile(orphan, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	mustExec(t, d, `UPDATE watch_state SET position_ms = 99 WHERE account_id = uid(103)`)
	fresh, err := s.SnapshotGzip(ctx, uid.N(201))
	if err != nil {
		t.Fatal(err)
	}
	_ = fresh.Close()
	if fresh.Version <= first.Version {
		t.Fatalf("a change the household sees left the snapshot at %d", fresh.Version)
	}
	left, _ := filepath.Glob(filepath.Join(s.Dir, "*"))
	if !slices.Equal(left, []string{strings.TrimSuffix(fresh.Path, ".gz"), fresh.Path}) {
		t.Errorf("cache holds %v", left)
	}
}
