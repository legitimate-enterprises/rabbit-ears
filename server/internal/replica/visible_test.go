package replica_test

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strconv"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/dbtest"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/replica"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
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
// profile, as pairs names them.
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
	addressed := `SELECT a.id FROM account a WHERE a.email = %[1]s.email AND a.id <> %[1]s.from_id AND a.id IN (SELECT account_id FROM membership)`
	for _, q := range []string{
		`SELECT (` + fmt.Sprintf(addressed, "r") + `), from_id FROM friend_request r`,
		`SELECT (` + fmt.Sprintf(addressed, "o") + `), from_id FROM profile_offer o`,
		`SELECT (` + fmt.Sprintf(addressed, "o") + `), profile_id FROM profile_offer o`,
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

// After every kind of write that changes who sees whom, the stored
// account_visible holds exactly the pairs account.Repo.Sees and the
// requests and offers answer, and every household's client catches up by
// diff to what a fresh snapshot holds; a change of membership alone still
// makes it snapshot.
func TestStoredPairsFollowEveryWrite(t *testing.T) {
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
	for _, w := range []struct {
		write      string
		membership bool
	}{
		{`INSERT INTO friendship (a_id, b_id, created_at) VALUES (min(uid(101), uid(131)), max(uid(101), uid(131)), 0)`, false},
		{`INSERT INTO friend_request (id, from_id, email, expires_at, created_at, modified_at) VALUES (uid(601), uid(141), 'partner@example.test', 9, 0, 0)`, false},
		// Accepting deletes the request and makes the friendship.
		{`DELETE FROM friend_request WHERE id = uid(601);
			INSERT INTO friendship (a_id, b_id, created_at) VALUES (min(uid(102), uid(141)), max(uid(102), uid(141)), 0)`, false},
		{`INSERT INTO friend_request (id, from_id, email, expires_at, created_at, modified_at) VALUES (uid(602), uid(131), 'bob@example.test', 9, 0, 0)`, false},
		{`INSERT INTO friend_request_decline (account_id, request_id, created_at) VALUES (uid(121), uid(602), 0)`, false},
		{`DELETE FROM friend_request WHERE expires_at <= 9`, false},
		{`INSERT INTO account (id, kind, name, household_id, created_at, modified_at) VALUES (uid(142), 'kid', 'Sid', uid(205), 0, 0)`, false},
		{`INSERT INTO profile_offer (id, profile_id, household_id, from_id, email, expires_at, created_at, modified_at) VALUES
			(uid(603), uid(142), uid(205), uid(141), 'bob@example.test', 9, 0, 0)`, false},
		{`INSERT INTO profile_offer_decline (account_id, offer_id, created_at) VALUES (uid(121), uid(603), 0)`, false},
		{`DELETE FROM profile_offer WHERE expires_at <= 9`, false},
		{`INSERT INTO profile_offer (id, profile_id, household_id, from_id, email, expires_at, created_at, modified_at) VALUES
			(uid(604), uid(142), uid(205), uid(141), 'helga@example.test', 9, 0, 0)`, false},
		// Accepting puts the profile into the receiver's household.
		{`INSERT INTO household_member (household_id, account_id, created_at) VALUES (uid(202), uid(142), 0);
			DELETE FROM profile_offer WHERE id = uid(604)`, true},
		{`DELETE FROM household_member WHERE household_id = uid(202) AND account_id = uid(142)`, true},
		{`INSERT INTO account (id, kind, email, name, household_id, created_at, modified_at) VALUES (uid(151), 'adult', 'new@example.test', 'New', uid(203), 0, 0)`, false},
		{`UPDATE account SET password_hash = 'h' WHERE id = uid(151)`, false},
		{`UPDATE account SET kind = 'adult' WHERE id = uid(103)`, false},
		{`UPDATE account SET kind = 'kid', email = NULL, password_hash = NULL WHERE id = uid(103)`, false},
		{`UPDATE account SET revoked_at = 5 WHERE id = uid(121)`, false},
		{`UPDATE account SET revoked_at = NULL WHERE id = uid(121)`, false},
		{`UPDATE account SET email = 'bobby@example.test' WHERE id = uid(121)`, true},
		{`UPDATE account SET household_id = uid(202) WHERE id = uid(103)`, true},
		{`DELETE FROM account WHERE id = uid(142)`, false},
		{`DELETE FROM friendship WHERE a_id = min(uid(101), uid(131)) AND b_id = max(uid(101), uid(131))`, false},
		// Partner alone in 201 knows Bob, and Sam.
		{`DELETE FROM account WHERE id = uid(102)`, false},
		{`DELETE FROM household WHERE id = uid(205)`, true},
	} {
		mustExec(t, d, w.write)
		if got, want := pairs(t, d), pairsWanted(t, d); !slices.Equal(got, want) {
			t.Errorf("after %s account_visible\n%v\nwant\n%v", w.write, got, want)
		}
		for _, h := range households {
			if count(t, d, `SELECT count(*) FROM household WHERE id = ?`, uid.N(h)) == 0 {
				continue
			}
			if w.membership {
				v, err := pull(ctx, s, uid.N(h), copies[h], versions[h])
				if err != nil {
					t.Fatal(err)
				}
				versions[h] = v
			} else {
				versions[h] = diffPull(t, s, uid.N(h), copies[h], versions[h], fmt.Sprintf("%d after %s", h, w.write))
			}
			converged(t, d, uid.N(h), copies[h], versions[h], fmt.Sprintf("%d after %s", h, w.write))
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
// profile offered, with the profile addressed alone.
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
