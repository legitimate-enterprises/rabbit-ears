package replica_test

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strconv"
	"testing"

	"github.com/rabbitears-media/server/server/internal/account"
	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/db/dbtest"
	"github.com/rabbitears-media/server/server/internal/replica"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// people is household 201 of adults Curt (101) and Partner (102) and kid K
// (103); Helga (111) of 202 with kid Hank (112); Bob (121) of 203; Zara
// (131) of 204, Helga's friend; and Sam (141) of 205, a stranger to all.
// Curt is friends with Helga, Partner with Bob.
const people = `
INSERT INTO account (id, kind, email, name, password_hash, created_at, modified_at) VALUES
  (uid(101), 'adult', 'curt@example.test', 'Curt', 'h', 0, 0), (uid(102), 'adult', 'partner@example.test', 'Partner', 'h', 0, 0),
  (uid(111), 'adult', 'helga@example.test', 'Helga', 'h', 0, 0), (uid(121), 'adult', 'bob@example.test', 'Bob', 'h', 0, 0),
  (uid(131), 'adult', 'zara@example.test', 'Zara', 'h', 0, 0), (uid(141), 'adult', 'sam@example.test', 'Sam', 'h', 0, 0);
INSERT INTO household (id, name, adult_id, created_at, modified_at) VALUES
  (uid(201), 'Home', uid(101), 0, 0), (uid(202), 'Helga''s', uid(111), 0, 0), (uid(203), 'Bob''s', uid(121), 0, 0),
  (uid(204), 'Zara''s', uid(131), 0, 0), (uid(205), 'Sam''s', uid(141), 0, 0);
UPDATE account SET household_id = uid(201) WHERE id IN (uid(101), uid(102));
UPDATE account SET household_id = uid(202) WHERE id = uid(111);
UPDATE account SET household_id = uid(203) WHERE id = uid(121);
UPDATE account SET household_id = uid(204) WHERE id = uid(131);
UPDATE account SET household_id = uid(205) WHERE id = uid(141);
INSERT INTO account (id, kind, name, household_id, created_at, modified_at) VALUES
  (uid(103), 'kid', 'K', uid(201), 0, 0), (uid(112), 'kid', 'Hank', uid(202), 0, 0);
INSERT INTO friendship (a_id, b_id, created_at) VALUES
  (min(uid(101), uid(111)), max(uid(101), uid(111)), 0), (min(uid(102), uid(121)), max(uid(102), uid(121)), 0),
  (min(uid(111), uid(131)), max(uid(111), uid(131)), 0);
`

func peopleDB(t *testing.T) *sql.DB {
	t.Helper()
	d := dbtest.Open(t)
	mustExec(t, d, people)
	return d
}

// pairs is the snapshot's account_visible as "profile>account" of fixture
// numbers.
func pairs(t *testing.T, r *sql.DB) []string {
	t.Helper()
	names := map[string]string{}
	for _, n := range []int{101, 102, 103, 111, 112, 121, 131, 141, 142, 151} {
		id := uid.N(n)
		names[string(id[:])] = strconv.Itoa(n)
	}
	var out []string
	rows, err := r.Query(`SELECT profile_id, account_id FROM account_visible`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var p, a []byte
		if err := rows.Scan(&p, &a); err != nil {
			t.Fatal(err)
		}
		out = append(out, names[string(p)]+">"+names[string(a)])
	}
	slices.Sort(out)
	return out
}

func want(p ...string) []string {
	slices.Sort(p)
	return p
}

// home is household 201's pairs among themselves.
var home = []string{"101>102", "101>103", "102>101", "102>103", "103>101", "103>102"}

// Each profile of the household sees its household and its own friends,
// and no friend of another profile; the join holds exactly what
// account.Repo.Sees answers.
func TestAccountVisibleIsEachProfilesOwn(t *testing.T) {
	d := peopleDB(t)
	r, _ := snapshotOf(t, syncOf(t, d), uid.N(201))
	if got, w := pairs(t, r), want(append([]string{"101>111", "102>121"}, home...)...); !slices.Equal(got, w) {
		t.Errorf("account_visible %v, want %v", got, w)
	}
	repo := account.New(d)
	for _, p := range []int{101, 102, 103} {
		a, err := repo.Get(uid.N(p))
		if err != nil {
			t.Fatal(err)
		}
		for _, x := range []int{101, 102, 103, 111, 112, 121, 131, 141} {
			sees, err := repo.Sees(a, uid.N(x))
			if err != nil {
				t.Fatal(err)
			}
			if held := count(t, r, `SELECT count(*) FROM account_visible WHERE profile_id = ? AND account_id = ?`, uid.N(p), uid.N(x)) == 1; held != sees {
				t.Errorf("%d sees %d: %v, join holds it: %v", p, x, sees, held)
			}
		}
	}
	if count(t, r, `SELECT count(*) FROM account_card WHERE id = ?`, uid.N(111)) != 1 {
		t.Error("no card of Helga")
	}
	if count(t, r, `SELECT count(*) FROM account_card WHERE id IN (?, ?, ?)`, uid.N(112), uid.N(131), uid.N(141)) != 0 {
		t.Error("a card of someone no profile sees")
	}
}

// diffPull pulls household's c from since as pull does, failing if the
// server asks it to snapshot.
func diffPull(t *testing.T, s *replica.Sync, household uid.ID, c copyOf, since *int64, when string) *int64 {
	t.Helper()
	ctx := context.Background()
	if p, err := s.Changes(ctx, household, since, "", 1000); err != nil || p.Mode != replica.Diff {
		t.Fatalf("%s: %v asks for %v", when, err, p.Mode)
	}
	since, err := pull(ctx, s, household, c, since)
	if err != nil {
		t.Fatal(err)
	}
	return since
}

// pairKey is the copyOf key of account_visible's pair of fixture ids.
func pairKey(p, a int) string { return "[" + u(p) + " " + u(a) + "]" }

// A friendship reaches its households as a diff: the pair and the friend's
// card, household and friendship. Unfriending tombstones the pair and, once
// no profile sees her, those.
func TestAFriendshipReachesItsHouseholdsAsADiff(t *testing.T) {
	ctx := context.Background()
	d := peopleDB(t)
	s := syncOf(t, d)
	c := copyOf{}
	since, err := pull(ctx, s, uid.N(201), c, nil)
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, d, `INSERT INTO friendship (a_id, b_id, created_at) VALUES (min(uid(101), uid(131)), max(uid(101), uid(131)), 0)`)
	since = diffPull(t, s, uid.N(201), c, since, "befriending Zara")
	if c["account_visible"][pairKey(101, 131)] == "" || c["account_card"][key(131)] == "" || c["friend_card"][key(131)] == "" ||
		c["household"][key(204)] == "" {
		t.Error("befriending Zara brings no pair, card or household of hers")
	}
	converged(t, d, uid.N(201), c, since, "after befriending Zara")

	unfriend := `DELETE FROM friendship WHERE a_id = min(uid(101), uid(111)) AND b_id = max(uid(101), uid(111))`
	mustExec(t, d, unfriend)
	since = diffPull(t, s, uid.N(201), c, since, "unfriending Helga")
	if c["account_visible"][pairKey(101, 111)] != "" || c["account_card"][key(111)] != "" || c["friend_card"][key(111)] != "" ||
		c["household"][key(202)] != "" {
		t.Error("unfriending Helga leaves her pair, card or household")
	}
	converged(t, d, uid.N(201), c, since, "after unfriending Helga")

	// Another profile still seeing her keeps her card, not Curt's pair.
	mustExec(t, d, `INSERT INTO friendship (a_id, b_id, created_at) VALUES (min(uid(101), uid(111)), max(uid(101), uid(111)), 0),
		(min(uid(102), uid(111)), max(uid(102), uid(111)), 0)`)
	since = diffPull(t, s, uid.N(201), c, since, "befriending Helga twice")
	mustExec(t, d, unfriend)
	since = diffPull(t, s, uid.N(201), c, since, "unfriending Helga again")
	if c["account_visible"][pairKey(101, 111)] != "" || c["account_card"][key(111)] == "" {
		t.Error("Curt keeps the pair, or Partner's friend lost her card")
	}
	converged(t, d, uid.N(201), c, since, "after unfriending Helga again")
}

// A profile made, joining, changing kind, revoked or deleted in one
// household makes no household snapshot; every one catches up by diff.
func TestAProfileElsewhereMakesNoOneSnapshot(t *testing.T) {
	ctx := context.Background()
	d := peopleDB(t)
	s := syncOf(t, d)
	households := []int{201, 202, 203, 204, 205}
	copies, versions := map[int]copyOf{}, map[int]*int64{}
	for _, h := range households {
		copies[h] = copyOf{}
		v, err := pull(ctx, s, uid.N(h), copies[h], nil)
		if err != nil {
			t.Fatal(err)
		}
		versions[h] = v
	}
	for _, q := range []string{
		`INSERT INTO account (id, kind, name, household_id, created_at, modified_at) VALUES (uid(142), 'kid', 'Sid', uid(205), 0, 0)`,
		`INSERT INTO account (id, kind, email, name, household_id, created_at, modified_at) VALUES (uid(151), 'adult', 'new@example.test', 'New', uid(203), 0, 0)`,
		`UPDATE account SET password_hash = 'h' WHERE id = uid(151)`,
		`UPDATE account SET kind = 'adult' WHERE id = uid(103)`,
		`UPDATE account SET revoked_at = 5 WHERE id = uid(121)`,
		`UPDATE account SET revoked_at = NULL WHERE id = uid(121)`,
		`DELETE FROM account WHERE id = uid(142)`,
	} {
		mustExec(t, d, q)
		for _, h := range households {
			versions[h] = diffPull(t, s, uid.N(h), copies[h], versions[h], q)
			converged(t, d, uid.N(h), copies[h], versions[h], fmt.Sprintf("%d after %s", h, q))
		}
	}
}

// pairsWanted is every pair account.Repo.Sees answers among d's profiles
// and accounts, with each stranger's friend request or profile offer to a
// profile that has not declined it, as pairs names them.
func pairsWanted(t *testing.T, d *sql.DB) []string {
	t.Helper()
	ids := func(q string) []uid.ID {
		rows, err := d.Query(q)
		out, err := db.Collect(rows, err, db.Column[uid.ID])
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	name := func(id uid.ID) string {
		for _, n := range []int{101, 102, 103, 111, 112, 121, 131, 141, 142, 151} {
			if uid.N(n) == id {
				return strconv.Itoa(n)
			}
		}
		return ""
	}
	repo := account.New(d)
	var out []string
	for _, p := range ids(`SELECT DISTINCT account_id FROM membership`) {
		a, err := repo.Get(p)
		if err != nil {
			t.Fatal(err)
		}
		for _, x := range ids(`SELECT id FROM account`) {
			if sees, err := repo.Sees(a, x); err != nil {
				t.Fatal(err)
			} else if sees {
				out = append(out, name(p)+">"+name(x))
			}
		}
	}
	addressed := `SELECT a.id FROM account a WHERE a.email = %[1]s.email AND a.id <> %[1]s.from_id AND a.id IN (SELECT account_id FROM membership)
		AND a.id NOT IN (SELECT account_id FROM %[2]s_decline WHERE %[3]s_id = %[1]s.id)`
	request, offer := fmt.Sprintf(addressed, "r", "friend_request", "request"), fmt.Sprintf(addressed, "o", "profile_offer", "offer")
	for _, q := range []string{
		`SELECT (` + request + `), from_id FROM friend_request r`,
		`SELECT (` + offer + `), from_id FROM profile_offer o`,
		`SELECT (` + offer + `), profile_id FROM profile_offer o`,
	} {
		rows, err := d.Query(q)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var p *uid.ID
			var x uid.ID
			if err := rows.Scan(&p, &x); err != nil {
				t.Fatal(err)
			}
			if p != nil && !slices.Contains(out, name(*p)+">"+name(x)) {
				out = append(out, name(*p)+">"+name(x))
			}
		}
		if err := rows.Close(); err != nil {
			t.Fatal(err)
		}
	}
	slices.Sort(out)
	return out
}

// holdings gives people what a household holds besides one another: items,
// watch states and favorites, playlists of Curt, Helga and Bob, Helga's
// private station on her playlist 503, and Zara's device with a download.
const holdings = `
INSERT INTO library (id, name, kind, created_at, modified_at) VALUES (uid(1000), 'L', 'movies', 0, 0);
WITH RECURSIVE n(x) AS (SELECT 1001 UNION ALL SELECT x + 1 FROM n WHERE x < 1100)
INSERT INTO item (id, library_id, kind, parsed_title, path, added_at, created_at, modified_at)
  SELECT uid(x), uid(1000), 'movie', 'M' || x, '/m/' || x, 0, 0, 0 FROM n;
INSERT INTO watch_state (account_id, item_id, changed_at) SELECT id, uid(1001), 0 FROM account UNION ALL SELECT id, uid(1002), 0 FROM account;
INSERT INTO favorite (account_id, item_id, created_at) SELECT id, uid(1003), 0 FROM account;
INSERT INTO playlist (id, account_id, name, kind, created_at, modified_at, created_by, modified_by) VALUES
  (uid(501), uid(101), 'Curt''s', 'movies', 0, 0, uid(101), uid(101)), (uid(503), uid(111), 'Helga''s', 'movies', 0, 0, uid(111), uid(111)),
  (uid(504), uid(111), 'Helga''s other', 'movies', 0, 0, uid(111), uid(111)), (uid(505), uid(121), 'Bob''s', 'movies', 0, 0, uid(121), uid(121));
INSERT INTO playlist_entry (id, playlist_id, item_id, rank, added_at, created_at, modified_at, created_by, modified_by) VALUES
  (uid(2001), uid(501), uid(1001), 'a0', 0, 0, 0, uid(101), uid(102)), (uid(2002), uid(503), uid(1002), 'a0', 0, 0, 0, uid(111), uid(112)),
  (uid(2003), uid(504), uid(1003), 'a0', 0, 0, 0, uid(111), uid(111)), (uid(2004), uid(505), uid(1004), 'a0', 0, 0, 0, uid(121), uid(121));
INSERT INTO station (id, account_id, playlist_id, name, visibility, created_at, modified_at, created_by, modified_by) VALUES
  (uid(701), uid(111), uid(503), 'Helga TV', 'private', 0, 0, uid(111), uid(111));
INSERT INTO station_day (station_id, weekday) VALUES (uid(701), 1);
INSERT INTO device (id, token_hash, name, platform, account_id, household_id, created_at, modified_at)
  VALUES (uid(801), 't801', 'Zara TV', 'tvos', uid(131), uid(204), 0, 0);
INSERT INTO media_file (id, path, size_bytes, file_modified_at, created_at, modified_at) VALUES (uid(901), '/m/1001.mp4', 1, 0, 0, 0);
INSERT INTO download (id, device_id, account_id, item_id, media_file_id, quality, created_at, modified_at)
  VALUES (uid(902), uid(801), uid(131), uid(1001), uid(901), 'original', 0, 0);
`

// scopeVersion is household's own scope version, 0 for none.
func scopeVersion(t *testing.T, d *sql.DB, household int) int64 {
	t.Helper()
	return count(t, d, `SELECT COALESCE((SELECT version FROM sync_scope WHERE household_id = ?), 0)`, uid.N(household))
}

// After every kind of write that changes who sees whom or which rows a
// household holds, the stored account_visible holds exactly the pairs
// account.Repo.Sees and the requests and offers answer, and every
// household's client catches up by diff to what a fresh snapshot holds,
// whether it pulls after each write or only now and then. Only a device
// moving makes a household snapshot, and only the one it moves to, whose
// scope version alone moves.
func TestStoredPairsFollowEveryWrite(t *testing.T) {
	ctx := context.Background()
	d := peopleDB(t)
	mustExec(t, d, holdings)
	s := syncOf(t, d)
	households := []int{201, 202, 203, 204, 205}
	exists := func(h int) bool { return count(t, d, `SELECT count(*) FROM household WHERE id = ?`, uid.N(h)) == 1 }
	// copies pull after every write, lazy ones where a write says.
	copies, versions := map[int]copyOf{}, map[int]*int64{}
	lazy, lazyVersions, movedTo := map[int]copyOf{}, map[int]*int64{}, map[int]bool{}
	for _, h := range households {
		copies[h], lazy[h] = copyOf{}, copyOf{}
		v, err := pull(ctx, s, uid.N(h), copies[h], nil)
		if err != nil {
			t.Fatal(err)
		}
		versions[h] = v
		if lazyVersions[h], err = pull(ctx, s, uid.N(h), lazy[h], nil); err != nil {
			t.Fatal(err)
		}
	}
	pullLazy := func(when string) {
		for _, h := range households {
			if !exists(h) {
				continue
			}
			if movedTo[h] {
				v, err := pull(ctx, s, uid.N(h), lazy[h], lazyVersions[h])
				if err != nil {
					t.Fatal(err)
				}
				lazyVersions[h] = v
			} else {
				lazyVersions[h] = diffPull(t, s, uid.N(h), lazy[h], lazyVersions[h], fmt.Sprintf("lazy %d %s", h, when))
			}
			converged(t, d, uid.N(h), lazy[h], lazyVersions[h], fmt.Sprintf("lazy %d %s", h, when))
		}
		clear(movedTo)
	}
	_, global := clock(t, d)
	for _, w := range []struct {
		write string
		// moves is the household a device moves to, which alone snapshots.
		moves int
		lazy  bool
	}{
		{write: `INSERT INTO friendship (a_id, b_id, created_at) VALUES (min(uid(101), uid(131)), max(uid(101), uid(131)), 0)`},
		{write: `INSERT INTO friend_request (id, from_id, email, expires_at, created_at, modified_at) VALUES (uid(601), uid(141), 'partner@example.test', 9, 0, 0)`},
		// Accepting deletes the request and makes the friendship.
		{write: `DELETE FROM friend_request WHERE id = uid(601);
			INSERT INTO friendship (a_id, b_id, created_at) VALUES (min(uid(102), uid(141)), max(uid(102), uid(141)), 0)`},
		{write: `INSERT INTO friend_request (id, from_id, email, expires_at, created_at, modified_at) VALUES (uid(602), uid(131), 'bob@example.test', 9, 0, 0)`},
		{write: `INSERT INTO friend_request_decline (account_id, request_id, created_at) VALUES (uid(121), uid(602), 0)`},
		{write: `DELETE FROM friend_request WHERE expires_at <= 9`},
		{write: `INSERT INTO account (id, kind, name, household_id, created_at, modified_at) VALUES (uid(142), 'kid', 'Sid', uid(205), 0, 0)`},
		{write: `INSERT INTO profile_offer (id, profile_id, household_id, from_id, email, expires_at, created_at, modified_at) VALUES
			(uid(603), uid(142), uid(205), uid(141), 'bob@example.test', 9, 0, 0)`},
		{write: `INSERT INTO profile_offer_decline (account_id, offer_id, created_at) VALUES (uid(121), uid(603), 0)`},
		{write: `DELETE FROM profile_offer WHERE expires_at <= 9`},
		{write: `INSERT INTO profile_offer (id, profile_id, household_id, from_id, email, expires_at, created_at, modified_at) VALUES
			(uid(604), uid(142), uid(205), uid(141), 'helga@example.test', 9, 0, 0)`},
		// Accepting puts the profile into the receiver's household.
		{write: `INSERT INTO household_member (household_id, account_id, created_at) VALUES (uid(202), uid(142), 0);
			DELETE FROM profile_offer WHERE id = uid(604)`},
		{write: `DELETE FROM household_member WHERE household_id = uid(202) AND account_id = uid(142)`},
		{write: `INSERT INTO playlist_share (playlist_id, account_id, access, created_at) VALUES (uid(501), uid(111), 'read', 0)`},
		{write: `INSERT INTO playlist_household_share (playlist_id, household_id, access, created_at) VALUES (uid(503), uid(201), 'read', 0)`},
		{write: `INSERT INTO friend_request (id, from_id, email, expires_at, created_at, modified_at) VALUES (uid(605), uid(141), 'zara@example.test', 99, 0, 0);
			INSERT INTO profile_offer (id, profile_id, household_id, from_id, email, expires_at, created_at, modified_at) VALUES
			(uid(606), uid(142), uid(205), uid(141), 'zara@example.test', 99, 0, 0)`},
		// Zara declines both; the offer still names its household to hers.
		{write: `INSERT INTO friend_request_decline (account_id, request_id, created_at) VALUES (uid(131), uid(605), 0);
			INSERT INTO profile_offer_decline (account_id, offer_id, created_at) VALUES (uid(131), uid(606), 0)`},
		// Zara joins Curt's household too, bringing her own, her friend and
		// what is sent to her.
		{write: `INSERT INTO household_member (household_id, account_id, created_at) VALUES (uid(201), uid(131), 0)`},
		{write: `UPDATE station SET visibility = 'household' WHERE id = uid(701)`},
		{write: `UPDATE station SET visibility = 'server' WHERE id = uid(701)`, lazy: true},
		// Each deleted while a lazy client holds it, which then leaves
		// that client's scope before it pulls again.
		{write: `DELETE FROM watch_state WHERE account_id = uid(131) AND item_id = uid(1001)`},
		{write: `DELETE FROM station_day WHERE station_id = uid(701)`},
		{write: `UPDATE station SET playlist_id = uid(504) WHERE id = uid(701)`},
		{write: `UPDATE station SET account_id = uid(112) WHERE id = uid(701)`},
		{write: `UPDATE playlist SET account_id = uid(112) WHERE id = uid(503)`},
		{write: `UPDATE station SET visibility = 'household' WHERE id = uid(701)`},
		// Hank's household station and playlists move with him.
		{write: `UPDATE account SET household_id = uid(203) WHERE id = uid(112)`},
		{write: `DELETE FROM household_member WHERE household_id = uid(201) AND account_id = uid(131)`},
		// Unfriending ends the shares between the two.
		{write: `DELETE FROM playlist_share WHERE playlist_id = uid(501) AND account_id = uid(111);
			DELETE FROM friendship WHERE a_id = min(uid(101), uid(111)) AND b_id = max(uid(101), uid(111))`},
		{write: `DELETE FROM playlist_household_share WHERE playlist_id = uid(503)`},
		{write: `UPDATE device SET household_id = uid(203) WHERE id = uid(801)`, moves: 203},
		{write: `UPDATE station SET visibility = 'server' WHERE id = uid(701)`},
		{write: `UPDATE station SET visibility = 'private' WHERE id = uid(701)`},
		{write: `INSERT INTO station (id, account_id, playlist_id, name, visibility, created_at, modified_at) VALUES
			(uid(702), uid(121), uid(505), 'Bob TV', 'server', 0, 0)`, lazy: true},
		{write: `DELETE FROM station WHERE id = uid(701)`},
		{write: `INSERT INTO account (id, kind, email, name, household_id, created_at, modified_at) VALUES (uid(151), 'adult', 'new@example.test', 'New', uid(203), 0, 0)`},
		{write: `UPDATE account SET password_hash = 'h' WHERE id = uid(151)`},
		{write: `UPDATE account SET kind = 'adult' WHERE id = uid(103)`},
		{write: `UPDATE account SET kind = 'kid', email = NULL, password_hash = NULL WHERE id = uid(103)`},
		{write: `UPDATE account SET revoked_at = 5 WHERE id = uid(121)`},
		{write: `UPDATE account SET revoked_at = NULL WHERE id = uid(121)`},
		{write: `UPDATE account SET email = 'bobby@example.test' WHERE id = uid(121)`},
		{write: `UPDATE account SET household_id = uid(202) WHERE id = uid(103)`},
		{write: `DELETE FROM account WHERE id = uid(142)`},
		// Curt and Zara both join Helga's household, so unfriending leaves
		// Zara seen but her own household no longer 201's, and befriending
		// again brings it back.
		{write: `INSERT INTO household_member (household_id, account_id, created_at) VALUES (uid(202), uid(101), 0), (uid(202), uid(131), 0)`},
		{write: `DELETE FROM friendship WHERE a_id = min(uid(101), uid(131)) AND b_id = max(uid(101), uid(131))`},
		{write: `INSERT INTO friendship (a_id, b_id, created_at) VALUES (min(uid(101), uid(131)), max(uid(101), uid(131)), 0)`},
		// Partner alone in 201 knows Bob, and Sam.
		{write: `DELETE FROM account WHERE id = uid(102)`},
		{write: `DELETE FROM household WHERE id = uid(205)`, lazy: true},
	} {
		scopes := map[int]int64{}
		for _, h := range households {
			scopes[h] = scopeVersion(t, d, h)
		}
		mustExec(t, d, w.write)
		if got, want := pairs(t, d), pairsWanted(t, d); !slices.Equal(got, want) {
			t.Errorf("after %s account_visible\n%v\nwant\n%v", w.write, got, want)
		}
		if _, g := clock(t, d); g != global {
			t.Errorf("%s moved the server's scope version", w.write)
		}
		for _, h := range households {
			if !exists(h) {
				continue
			}
			when := fmt.Sprintf("%d after %s", h, w.write)
			if moved := scopeVersion(t, d, h) != scopes[h]; moved != (h == w.moves) {
				t.Errorf("%s: scope version moved %v", when, moved)
			}
			if h == w.moves {
				if p := changes(t, s, uid.N(h), versions[h], "", 1000); p.Mode != replica.Snapshot {
					t.Errorf("%s: %s, not a snapshot", when, p.Mode)
				}
				v, err := pull(ctx, s, uid.N(h), copies[h], versions[h])
				if err != nil {
					t.Fatal(err)
				}
				versions[h] = v
			} else {
				versions[h] = diffPull(t, s, uid.N(h), copies[h], versions[h], when)
			}
			converged(t, d, uid.N(h), copies[h], versions[h], when)
		}
		if w.moves != 0 {
			movedTo[w.moves] = true
		}
		if w.lazy {
			pullLazy("after " + w.write)
		}
	}
}

// A playlist shared across a friendship of someone else's brings no
// stranger: neither who a member's playlist is shared with, nor the owner of
// one shared with a member, nor a household shared with.
func TestSharesBringNoStranger(t *testing.T) {
	d := peopleDB(t)
	mustExec(t, d, `
INSERT INTO playlist (id, account_id, name, kind, created_at, modified_at) VALUES
  (uid(501), uid(101), 'Curt''s', 'movies', 0, 0), (uid(502), uid(131), 'Zara''s', 'movies', 0, 0),
  (uid(503), uid(111), 'Helga''s', 'movies', 0, 0);
INSERT INTO playlist_share (playlist_id, account_id, access, created_at) VALUES
  (uid(501), uid(131), 'read', 0), (uid(502), uid(101), 'read', 0), (uid(503), uid(101), 'read', 0), (uid(503), uid(131), 'read', 0);
INSERT INTO playlist_household_share (playlist_id, household_id, access, created_at) VALUES (uid(501), uid(205), 'read', 0);`)
	r, _ := snapshotOf(t, syncOf(t, d), uid.N(201))
	if got, w := pairs(t, r), want(append([]string{"101>111", "102>121"}, home...)...); !slices.Equal(got, w) {
		t.Errorf("account_visible %v, want %v", got, w)
	}
	for _, q := range []string{`account_card WHERE id IN (uid(131), uid(141))`, `household WHERE id IN (uid(204), uid(205))`} {
		if count(t, r, `SELECT count(*) FROM `+q) != 0 {
			t.Errorf("%s reaches the household", q)
		}
	}
}

// A stranger's friend request or profile offer pairs the stranger, and the
// profile offered, with the profile addressed alone, until it declines.
func TestARequestPairsItsAddresseeAlone(t *testing.T) {
	d := peopleDB(t)
	mustExec(t, d, `
INSERT INTO friend_request (id, from_id, email, expires_at, created_at, modified_at) VALUES (uid(601), uid(141), 'partner@example.test', 9, 0, 0);
INSERT INTO account (id, kind, name, household_id, created_at, modified_at) VALUES (uid(142), 'kid', 'Sid', uid(205), 0, 0);
INSERT INTO profile_offer (id, profile_id, household_id, from_id, email, expires_at, created_at, modified_at) VALUES
  (uid(602), uid(142), uid(205), uid(141), 'curt@example.test', 9, 0, 0);`)
	r, _ := snapshotOf(t, syncOf(t, d), uid.N(201))
	if got, w := pairs(t, r), want(append([]string{"101>142", "101>141", "101>111", "102>141", "102>121"}, home...)...); !slices.Equal(got, w) {
		t.Errorf("account_visible %v, want %v", got, w)
	}
	if count(t, r, `SELECT count(*) FROM account_card WHERE id IN (uid(141), uid(142))`) != 2 {
		t.Error("no card of the stranger or the profile offered")
	}
	mustExec(t, d, `
INSERT INTO friend_request_decline (account_id, request_id, created_at) VALUES (uid(102), uid(601), 0);
INSERT INTO profile_offer_decline (account_id, offer_id, created_at) VALUES (uid(101), uid(602), 0);`)
	r, _ = snapshotOf(t, syncOf(t, d), uid.N(201))
	if got, w := pairs(t, r), want(append([]string{"101>111", "102>121"}, home...)...); !slices.Equal(got, w) {
		t.Errorf("after the declines account_visible %v, want %v", got, w)
	}
}

// A household offering a member a profile reaches a household by diff when
// that member joins it, the offer declined or not, and leaves it when an
// email change takes the offer from the member. One offered by someone the
// member already sees, of a profile it already sees, comes and goes with
// the offer.
func TestAnOfferingHouseholdFollowsItsAddressee(t *testing.T) {
	ctx := context.Background()
	d := peopleDB(t)
	s := syncOf(t, d)
	households := []int{201, 204}
	copies, versions := map[int]copyOf{}, map[int]*int64{}
	for _, h := range households {
		copies[h] = copyOf{}
		v, err := pull(ctx, s, uid.N(h), copies[h], nil)
		if err != nil {
			t.Fatal(err)
		}
		versions[h] = v
	}
	for _, q := range []string{
		`INSERT INTO account (id, kind, name, household_id, created_at, modified_at) VALUES (uid(142), 'kid', 'Sid', uid(205), 0, 0);
			INSERT INTO profile_offer (id, profile_id, household_id, from_id, email, expires_at, created_at, modified_at) VALUES
			(uid(606), uid(142), uid(205), uid(141), 'zara@example.test', 99, 0, 0);
			INSERT INTO profile_offer_decline (account_id, offer_id, created_at) VALUES (uid(131), uid(606), 0)`,
		`INSERT INTO household_member (household_id, account_id, created_at) VALUES (uid(201), uid(131), 0)`,
		`UPDATE account SET email = 'zed@example.test' WHERE id = uid(131)`,
		`INSERT INTO household_member (household_id, account_id, created_at) VALUES (uid(202), uid(131), 0), (uid(203), uid(111), 0),
			(uid(203), uid(112), 0)`,
		`INSERT INTO profile_offer (id, profile_id, household_id, from_id, email, expires_at, created_at, modified_at) VALUES
			(uid(607), uid(112), uid(203), uid(111), 'zed@example.test', 99, 0, 0)`,
		`DELETE FROM profile_offer WHERE id = uid(607)`,
	} {
		mustExec(t, d, q)
		for _, h := range households {
			versions[h] = diffPull(t, s, uid.N(h), copies[h], versions[h], q)
			converged(t, d, uid.N(h), copies[h], versions[h], fmt.Sprintf("%d after %s", h, q))
		}
	}
}

// A household holds its members' households, its members' friends' own,
// and those offering a member a profile: not a friend's other households,
// nor a stranger's who asked to be friends.
func TestHouseholdsAreOnlyThoseNamed(t *testing.T) {
	d := peopleDB(t)
	mustExec(t, d, `
INSERT INTO household_member (household_id, account_id, created_at) VALUES (uid(204), uid(111), 0);
INSERT INTO friend_request (id, from_id, email, expires_at, created_at, modified_at) VALUES (uid(601), uid(141), 'partner@example.test', 9, 0, 0);`)
	held := func() []int {
		r, _ := snapshotOf(t, syncOf(t, d), uid.N(201))
		var out []int
		for _, h := range []int{201, 202, 203, 204, 205} {
			if count(t, r, `SELECT count(*) FROM household WHERE id = ?`, uid.N(h)) == 1 {
				out = append(out, h)
			}
		}
		return out
	}
	if got := held(); !slices.Equal(got, []int{201, 202, 203}) {
		t.Errorf("households %v, want 201 to 203", got)
	}
	mustExec(t, d, `
INSERT INTO account (id, kind, name, household_id, created_at, modified_at) VALUES (uid(142), 'kid', 'Sid', uid(205), 0, 0);
INSERT INTO profile_offer (id, profile_id, household_id, from_id, email, expires_at, created_at, modified_at) VALUES
  (uid(602), uid(142), uid(205), uid(141), 'curt@example.test', 9, 0, 0);`)
	if got := held(); !slices.Equal(got, []int{201, 202, 203, 205}) {
		t.Errorf("with an offer, households %v, want 201 to 203 and 205", got)
	}
}

// A client that never reads account_visible still holds no one its
// profiles may not see: every card and other household it holds is a
// member's, or is paired with one.
func TestOlderClientsHoldOnlyWhomAProfileSees(t *testing.T) {
	d := peopleDB(t)
	mustExec(t, d, `
INSERT INTO account (id, kind, email, name, household_id, revoked_at, password_hash, created_at, modified_at) VALUES
  (uid(151), 'adult', 'gone@example.test', 'Gone', uid(205), 5, 'h', 0, 0);
INSERT INTO friendship (a_id, b_id, created_at) VALUES (min(uid(101), uid(151)), max(uid(101), uid(151)), 0);
INSERT INTO playlist (id, account_id, name, kind, created_at, modified_at) VALUES (uid(501), uid(101), 'Curt''s', 'movies', 0, 0);
INSERT INTO playlist_share (playlist_id, account_id, access, created_at) VALUES (uid(501), uid(131), 'read', 0);
INSERT INTO friend_request (id, from_id, email, expires_at, created_at, modified_at) VALUES (uid(601), uid(141), 'partner@example.test', 9, 0, 0);`)
	r, _ := snapshotOf(t, syncOf(t, d), uid.N(201))
	seen := `SELECT account_id FROM account_visible UNION SELECT id FROM account`
	for _, q := range []string{
		`SELECT count(*) FROM account_card WHERE id NOT IN (` + seen + `)`,
		`SELECT count(*) FROM friend_card WHERE id NOT IN (` + seen + `)`,
		`SELECT count(*) FROM friendship WHERE a_id NOT IN (` + seen + `) OR b_id NOT IN (` + seen + `)`,
		`SELECT count(*) FROM friend_request_in WHERE from_id NOT IN (` + seen + `)`,
		`SELECT count(*) FROM household WHERE id <> (SELECT household_id FROM replica_meta)
			AND id NOT IN (SELECT household_id FROM account_card WHERE id IN (` + seen + `))`,
	} {
		if n := count(t, r, q); n != 0 {
			t.Errorf("%s = %d", q, n)
		}
	}
	if count(t, r, `SELECT count(*) FROM account_card WHERE id IN (uid(131), uid(151))`) != 0 {
		t.Error("a card of a stranger shared with, or of a revoked friend")
	}
}

// editorsHeld are household 201's snapshot editors of Helga's household,
// Partner's account and the occasion, as "created>modified" of fixture
// numbers, 0 for NULL.
func editorsHeld(t *testing.T, d *sql.DB) []string {
	t.Helper()
	r, _ := snapshotOf(t, syncOf(t, d), uid.N(201))
	var out []string
	for _, q := range []struct {
		table string
		id    int
	}{{"household", 202}, {"account", 102}, {"occasion", 301}} {
		var c, m int64
		row := r.QueryRow(`SELECT `+fixtureNo("created_by")+`, `+fixtureNo("modified_by")+` FROM `+q.table+` WHERE id = ?`, uid.N(q.id)) //nolint:gosec // the test's own names
		if err := row.Scan(&c, &m); err != nil {
			t.Fatalf("%s %d: %v", q.table, q.id, err)
		}
		out = append(out, fmt.Sprintf("%d>%d", c, m))
	}
	return out
}

// fixtureNo is the fixture number of the id in column c, 0 for NULL.
func fixtureNo(c string) string {
	s := `CASE ` + c
	for _, n := range []int{101, 102, 103, 111, 112, 121, 131, 141} {
		id := uid.N(n)
		s += fmt.Sprintf(` WHEN X'%x' THEN %d`, id[:], n)
	}
	return s + ` ELSE 0 END`
}

// The editors of a household, an account or an occasion reach a household
// only when it relates to them: Sam, a stranger, is NULL until a member
// befriends him or he joins the household, and NULL again after; each
// change reaches the household as a diff.
func TestPeopleRowsNameOnlyRelatedEditors(t *testing.T) {
	ctx := context.Background()
	d := peopleDB(t)
	mustExec(t, d, `UPDATE household SET created_by = uid(141), modified_by = uid(111) WHERE id = uid(202);
UPDATE account SET created_by = uid(141), modified_by = uid(111) WHERE id = uid(102);
INSERT INTO occasion (id, name, month, day, days_before, days_after, active, created_at, modified_at, created_by, modified_by)
  VALUES (uid(301), 'Snow', 1, 2, 3, 4, 1, 0, 0, uid(141), uid(102));`)
	if got, w := editorsHeld(t, d), []string{"0>111", "0>111", "0>102"}; !slices.Equal(got, w) {
		t.Errorf("with Sam a stranger: %v, want %v", got, w)
	}
	s := syncOf(t, d)
	c := copyOf{}
	since, err := pull(ctx, s, uid.N(201), c, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, step := range []struct{ write, when string }{
		{`INSERT INTO friendship (a_id, b_id, created_at) VALUES (min(uid(102), uid(141)), max(uid(102), uid(141)), 0)`, "befriending Sam"},
		{`DELETE FROM friendship WHERE a_id = min(uid(102), uid(141)) AND b_id = max(uid(102), uid(141))`, "unfriending Sam"},
		{`INSERT INTO household_member (household_id, account_id, created_at) VALUES (uid(201), uid(141), 0)`, "Sam joining"},
		{`DELETE FROM household_member WHERE household_id = uid(201) AND account_id = uid(141)`, "Sam leaving"},
	} {
		mustExec(t, d, step.write)
		since = diffPull(t, s, uid.N(201), c, since, step.when)
		converged(t, d, uid.N(201), c, since, "after "+step.when)
	}
	mustExec(t, d, `INSERT INTO friendship (a_id, b_id, created_at) VALUES (min(uid(102), uid(141)), max(uid(102), uid(141)), 0)`)
	if got, w := editorsHeld(t, d), []string{"141>111", "141>111", "141>102"}; !slices.Equal(got, w) {
		t.Errorf("with Sam a friend: %v, want %v", got, w)
	}
}

// A profile that moves household takes its outgoing friend request and the
// request and offer sent to it: its new household's diff brings them, and
// its old household, which no longer relates to them, drops them.
func TestAMovedProfileTakesItsRequestsAndOffers(t *testing.T) {
	ctx := context.Background()
	d := peopleDB(t)
	mustExec(t, d, `INSERT INTO friend_request (id, from_id, email, expires_at, created_at, modified_at) VALUES
  (uid(601), uid(102), 'sam@example.test', 99, 0, 0), (uid(602), uid(131), 'partner@example.test', 99, 0, 0);
INSERT INTO profile_offer (id, profile_id, household_id, from_id, email, expires_at, created_at, modified_at) VALUES
  (uid(603), uid(112), uid(202), uid(111), 'partner@example.test', 99, 0, 0);`)
	s := syncOf(t, d)
	copies, since := map[int]copyOf{}, map[int]*int64{}
	for _, h := range []int{201, 203} {
		copies[h] = copyOf{}
		v, err := pull(ctx, s, uid.N(h), copies[h], nil)
		if err != nil {
			t.Fatal(err)
		}
		since[h] = v
	}
	held := func(h int) []bool {
		c := copies[h]
		return []bool{c["friend_request"][key(601)] != "", c["friend_request_in"][key(602)] != "", c["profile_offer_in"][key(603)] != ""}
	}
	if got := held(201); !slices.Equal(got, []bool{true, true, true}) {
		t.Fatalf("Partner's household holds %v of the request, the request to her and the offer to her", got)
	}
	mustExec(t, d, `UPDATE account SET household_id = uid(203) WHERE id = uid(102)`)
	for _, h := range []int{201, 203} {
		since[h] = diffPull(t, s, uid.N(h), copies[h], since[h], fmt.Sprintf("%d after Partner moved", h))
		converged(t, d, uid.N(h), copies[h], since[h], fmt.Sprintf("%d after Partner moved", h))
	}
	if got := held(203); !slices.Equal(got, []bool{true, true, true}) {
		t.Errorf("her new household holds %v", got)
	}
	if got := held(201); !slices.Equal(got, []bool{false, false, false}) {
		t.Errorf("her old household still holds %v", got)
	}
}
