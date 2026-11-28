package smart

import (
	"database/sql"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// now is the instant the tests evaluate at, midday so whole days since a
// date and since an instant differ.
var now = time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC)

const day = int64(24 * time.Hour / time.Millisecond)

// ago is the Unix ms d before now.
func ago(d int64) int64 { return now.UnixMilli() - d }

// rulesOf is the rules of the default of key.
func rulesOf(t *testing.T, key string) Rules {
	t.Helper()
	for _, d := range Defaults {
		if d.Key == key {
			return d.Rules
		}
	}
	t.Fatalf("no default %s", key)
	return Rules{}
}

// listFor is what r selects for a music list owned by owner, at now.
func listFor(t *testing.T, d *sql.DB, owner int, r Rules) []uid.ID {
	t.Helper()
	if err := Validate("music", &r); err != nil {
		t.Fatal(err)
	}
	q, args := compile("music", r, now)
	rows, err := d.Query(q, append([]any{uid.N(owner)}, args...)...)
	if err != nil {
		t.Fatalf("%s: %v", q, err)
	}
	defer func() { _ = rows.Close() }()
	out := []uid.ID{}
	for rows.Next() {
		var id uid.ID
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		out = append(out, id)
	}
	return out
}

// song adds song id, track n of album, added at added (Unix ms).
func song(t *testing.T, d *sql.DB, id, album, n int, added int64, explicit bool) {
	t.Helper()
	exec(t, d, `INSERT INTO item (id, library_id, parent_id, kind, parsed_title, track_number, explicit, added_at, created_at, modified_at)
		VALUES (uid(?), uid(3), uid(?), 'song', ?, ?, ?, ?, 0, 0)`, id, album, fmt.Sprint("Song ", id), n, explicit, added)
}

// album adds album id under Radiohead, of year and with a shown release
// date unless it is empty.
func album(t *testing.T, d *sql.DB, id int, title string, year *int, release string) {
	t.Helper()
	exec(t, d, `INSERT INTO item (id, library_id, parent_id, kind, parsed_title, parsed_year, added_at, created_at, modified_at)
		VALUES (uid(?), uid(3), uid(300), 'album', ?, ?, 0, 0, 0)`, id, title, year)
	if release != "" {
		exec(t, d, `INSERT INTO item_metadata (item_id, source, release_date) VALUES (uid(?), 'local', ?)`, id, release)
	}
}

// played gives owner a watch state of song with plays at each instant and
// last played at last (0 for none), counting count plays in all.
func played(t *testing.T, d *sql.DB, owner, song, count int, last int64, at ...int64) {
	t.Helper()
	var lp any
	if last != 0 {
		lp = last
	}
	exec(t, d, `INSERT INTO watch_state (account_id, item_id, play_count, last_played_at, changed_at) VALUES (uid(?), uid(?), ?, ?, 0)`,
		owner, song, count, lp)
	for _, a := range at {
		exec(t, d, `INSERT INTO play (account_id, item_id, played_at) VALUES (uid(?), uid(?), ?)`, owner, song, a)
	}
}

func year(y int) *int { return &y }

// Each default over a known library, at the edges of its 90 days.
func TestTheDefaultsHoldWhatTheyName(t *testing.T) {
	d := open(t)
	exec(t, d, `INSERT INTO household (id, name, adult_id, created_at, modified_at) VALUES (uid(20), 'Home', uid(10), 0, 0)`)
	exec(t, d, `INSERT INTO account (id, kind, name, household_id, created_at, modified_at) VALUES (uid(12), 'kid', 'Kit', uid(20), 0, 0)`)
	album(t, d, 310, "Fresh", nil, "")
	song(t, d, 311, 310, 1, ago(90*day)+1, false)             // 89 days and a bit: in
	song(t, d, 312, 310, 2, ago(90*day), false)               // 90 days: out
	song(t, d, 313, 310, 3, ago(1), true)                     // just now, explicit
	album(t, d, 320, "Late summer", year(2026), "2026-08-31") // 89 days before now's day: in
	song(t, d, 321, 320, 1, 0, false)
	album(t, d, 330, "Ninety", year(2026), "2026-08-30") // 90: out
	song(t, d, 331, 330, 1, 0, false)
	album(t, d, 340, "This year", year(2026), "") // a year alone counts as its last day: in
	song(t, d, 341, 340, 1, 0, false)
	album(t, d, 350, "Last year", year(2025), "") // 332 days: out
	song(t, d, 351, 350, 1, 0, false)
	album(t, d, 360, "This month", nil, "2026-11") // its last day, ahead: in
	song(t, d, 361, 360, 1, 0, false)

	// Ada: 341 three times in the window, 311 twice in it and five times
	// before, 321 once just inside, 331 only just outside; 351 started,
	// never finished.
	played(t, d, 10, 341, 3, ago(day), ago(day), ago(2*day), ago(89*day))
	played(t, d, 10, 311, 7, ago(10*day), ago(3*day), ago(10*day), ago(90*day), ago(100*day), ago(200*day), ago(300*day), ago(301*day))
	played(t, d, 10, 321, 1, ago(89*day+1), ago(90*day)+1)
	played(t, d, 10, 331, 4, ago(91*day), ago(90*day), ago(91*day))
	played(t, d, 10, 351, 0, ago(200*day))
	// Bo plays 331 a lot; Kit plays the explicit 313 and 341.
	played(t, d, 11, 331, 10, ago(day), ago(day), ago(2*day), ago(3*day))
	played(t, d, 12, 313, 2, ago(day), ago(day), ago(2*day))
	played(t, d, 12, 341, 1, ago(5*day), ago(5*day))
	exec(t, d, `INSERT INTO favorite (account_id, item_id, created_at) VALUES (uid(10), uid(321), ?), (uid(11), uid(341), ?),
		(uid(12), uid(313), ?), (uid(12), uid(311), ?)`, ago(5*day), ago(day), ago(day), ago(2*day))
	exec(t, d, `UPDATE favorite SET created_at = ? WHERE account_id = uid(10) AND item_id = uid(301)`, ago(day))

	for _, c := range []struct {
		key    string
		owner  int
		expect []uid.ID
	}{
		// Newest added first, by whole days since.
		{"new", 10, ids(313, 311)},
		{"new", 12, ids(311)},
		// Newest release first; a date known to its month or year alone
		// counts from its last day.
		{"released", 10, ids(341, 361, 321)},
		{"released", 12, ids(341, 361, 321)},
		// Plays in the last 90 days, most first; ties in album order.
		{"most-played", 10, ids(341, 311, 321)},
		{"most-played", 11, ids(331)},
		{"most-played", 12, ids(341)},
		// Played at least once, the longest unplayed first.
		{"least-recent", 10, ids(331, 321, 311, 341)},
		{"least-recent", 11, ids(331)},
		// The latest star first, an album's starring its songs.
		{"favorites", 10, ids(302, 303, 321)},
		{"favorites", 11, ids(341)},
		{"favorites", 12, ids(311)},
	} {
		t.Run(fmt.Sprint(c.key, " of ", c.owner), func(t *testing.T) {
			if got := listFor(t, d, c.owner, rulesOf(t, c.key)); !slices.Equal(got, c.expect) {
				t.Errorf("got %v, want %v", got, c.expect)
			}
		})
	}
}

// A list keeps its first 100 in its order: here newest added first, each
// day's songs in album order.
func TestALimitKeepsTheFirst(t *testing.T) {
	d := open(t)
	album(t, d, 310, "Long", nil, "")
	for n := 1; n <= 105; n++ {
		song(t, d, 400+n, 310, n, ago(int64(105-n)*day/2), false)
	}
	var want []uid.ID
	for k := 105; len(want) < 100; k -= 2 {
		want = append(want, uid.N(400+k-1), uid.N(400+k))
	}
	want = want[:100]
	if got := listFor(t, d, 10, rulesOf(t, "new")); !slices.Equal(got, want) {
		t.Errorf("got %v\nwant %v", got, want)
	}
}
