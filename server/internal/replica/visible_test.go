package replica_test

import (
	"context"
	"database/sql"
	"slices"
	"strconv"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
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

// Unfriending makes clients snapshot, and the snapshot drops the pair and,
// once no profile sees her, the card.
func TestUnfriendingDropsThePairAndTheCard(t *testing.T) {
	ctx := context.Background()
	d := peopleDB(t)
	s := syncOf(t, d)
	_, f := snapshotOf(t, s, uid.N(201))
	unfriend := `DELETE FROM friendship WHERE a_id = min(uid(101), uid(111)) AND b_id = max(uid(101), uid(111))`
	mustExec(t, d, unfriend)
	if p, err := s.Changes(ctx, uid.N(201), &f.Version, "", 100); err != nil || p.Mode != replica.Snapshot {
		t.Fatalf("after unfriending: %v, %v", p.Mode, err)
	}
	r, _ := snapshotOf(t, s, uid.N(201))
	if got, w := pairs(t, r), want(append([]string{"102>121"}, home...)...); !slices.Equal(got, w) {
		t.Errorf("account_visible %v, want %v", got, w)
	}
	for _, q := range []string{`account_card WHERE id = uid(111)`, `friend_card WHERE id = uid(111)`, `household WHERE id = uid(202)`,
		`friendship WHERE uid(111) IN (a_id, b_id)`} {
		if count(t, r, `SELECT count(*) FROM `+q) != 0 {
			t.Errorf("%s survives unfriending", q)
		}
	}

	// Another profile still seeing her keeps her card.
	mustExec(t, d, `INSERT INTO friendship (a_id, b_id, created_at) VALUES (min(uid(101), uid(111)), max(uid(101), uid(111)), 0),
		(min(uid(102), uid(111)), max(uid(102), uid(111)), 0)`)
	mustExec(t, d, unfriend)
	r, _ = snapshotOf(t, s, uid.N(201))
	if got, w := pairs(t, r), want(append([]string{"102>111", "102>121"}, home...)...); !slices.Equal(got, w) {
		t.Errorf("account_visible %v, want %v", got, w)
	}
	if count(t, r, `SELECT count(*) FROM account_card WHERE id = uid(111)`) != 1 {
		t.Error("Partner's friend lost her card")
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
