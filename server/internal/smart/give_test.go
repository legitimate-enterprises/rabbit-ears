package smart

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// given is each of owner's playlists as "name kind smart", by name.
func given(t *testing.T, d *sql.DB, owner int) []string {
	t.Helper()
	rows, err := d.Query(`SELECT name, kind, EXISTS (SELECT 1 FROM smart_list l WHERE l.playlist_id = p.id), created_by IS NULL
		FROM playlist p WHERE account_id = uid(?) ORDER BY name, id`, owner)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	out := []string{}
	for rows.Next() {
		var name, kind string
		var smart, server bool
		if err := rows.Scan(&name, &kind, &smart, &server); err != nil {
			t.Fatal(err)
		}
		out = append(out, fmt.Sprint(name, " ", kind, " ", smart, " ", server))
	}
	return out
}

var allFive = []string{"Favorites music true true", "Least recently played music true true", "Most played music true true",
	"New to the library music true true", "Newly released music true true"}

func run(t *testing.T, d *sql.DB) {
	t.Helper()
	s := New(d)
	s.Now = func() time.Time { return now }
	if _, err := s.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
}

// playlistNamed is the id of owner's playlist of name.
func playlistNamed(t *testing.T, d *sql.DB, owner int, name string) uid.ID {
	t.Helper()
	var id uid.ID
	if err := d.QueryRow(`SELECT id FROM playlist WHERE account_id = uid(?) AND name = ?`, owner, name).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

// Every profile but a revoked one is given the five once, as its own smart
// playlists with the defaults' rules, a kid too; one of a name it already
// has is given beside it.
func TestEveryProfileIsGivenTheDefaultsOnce(t *testing.T) {
	d := open(t)
	exec(t, d, `INSERT INTO household (id, name, adult_id, created_at, modified_at) VALUES (uid(20), 'Home', uid(10), 0, 0)`)
	exec(t, d, `INSERT INTO account (id, kind, name, household_id, created_at, modified_at) VALUES (uid(12), 'kid', 'Kit', uid(20), 0, 0)`)
	exec(t, d, `INSERT INTO account (id, kind, email, name, revoked_at, created_at, modified_at) VALUES (uid(13), 'adult', 'x@example.test', 'X', 1, 0, 0)`)
	exec(t, d, `INSERT INTO playlist (id, account_id, name, kind, created_at, modified_at) VALUES (uid(500), uid(11), 'Favorites', 'tv', 0, 0)`)
	run(t, d)
	for _, owner := range []int{10, 12} {
		if got := given(t, d, owner); !slices.Equal(got, allFive) {
			t.Errorf("%d given %v", owner, got)
		}
	}
	if got := given(t, d, 11); !slices.Equal(got, append([]string{"Favorites tv false true"}, allFive...)) {
		t.Errorf("Bo given %v", got)
	}
	if got := given(t, d, 13); len(got) != 0 {
		t.Errorf("a revoked profile given %v", got)
	}
	for _, def := range Defaults {
		id := playlistNamed(t, d, 10, def.Name)
		r, err := New(d).Rules(&id, nil)
		if err != nil || deref(*r) != deref(def.Rules) {
			t.Errorf("%s rules %s, want %s: %v", def.Name, deref(*r), deref(def.Rules), err)
		}
	}
	if got, _ := entries(t, d, playlistNamed(t, d, 10, "Favorites")); !slices.Equal(got, ids(302, 303)) {
		t.Errorf("Ada's Favorites hold %v", got)
	}

	// Ada deletes one, renames one and edits the rules of another; a
	// server started again gives none of them back.
	exec(t, d, `DELETE FROM playlist WHERE id = ?`, playlistNamed(t, d, 10, "Favorites"))
	exec(t, d, `UPDATE playlist SET name = 'Mine' WHERE id = ?`, playlistNamed(t, d, 10, "Most played"))
	p := playlistNamed(t, d, 10, "Newly released")
	edited := one("title", "is", str("Airbag"), nil)
	pl := playlistOf(t, d, 501, "music")
	exec(t, d, `DELETE FROM playlist WHERE id = uid(501)`)
	pl.ID = p
	if err := New(d).PutPlaylist(pl, &edited, &pl.AccountID); err != nil {
		t.Fatal(err)
	}
	run(t, d)
	run(t, d)
	want := []string{"Least recently played music true true", "Mine music true true", "New to the library music true true",
		"Newly released music true true"}
	if got := given(t, d, 10); !slices.Equal(got, want) {
		t.Errorf("after edits Ada has %v", got)
	}
	if r, _ := New(d).Rules(&p, nil); deref(*r) != deref(edited) {
		t.Errorf("edited rules became %s", deref(*r))
	}

	// A profile made later is given them at the next run.
	exec(t, d, `INSERT INTO account (id, kind, email, name, created_at, modified_at) VALUES (uid(14), 'adult', 'cy@example.test', 'Cy', 0, 0)`)
	run(t, d)
	if got := given(t, d, 14); !slices.Equal(got, allFive) {
		t.Errorf("a new profile given %v", got)
	}
	var n int
	if err := d.QueryRow(`SELECT COUNT(*) FROM default_playlist_given`).Scan(&n); err != nil || n != 4*len(Defaults) {
		t.Errorf("%d given recorded, %v", n, err)
	}
}

// Without a music library no profile is given any; once one is made, each
// is.
func TestNoMusicNoDefaults(t *testing.T) {
	d := open(t)
	exec(t, d, `DELETE FROM library WHERE kind = 'music'`)
	run(t, d)
	if got := given(t, d, 10); len(got) != 0 {
		t.Errorf("given %v without music", got)
	}
	exec(t, d, `INSERT INTO library (id, name, kind, created_at, modified_at) VALUES (uid(9), 'Songs', 'music', 0, 0)`)
	run(t, d)
	for _, owner := range []int{10, 11} {
		if got := given(t, d, owner); !slices.Equal(got, allFive) {
			t.Errorf("%d given %v", owner, got)
		}
	}
}
