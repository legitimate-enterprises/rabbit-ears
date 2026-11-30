package homerow_test

import (
	"errors"
	"slices"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/dbtest"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/homerow"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func TestHomeRows(t *testing.T) {
	d := dbtest.Open(t)
	a := &account.Account{Kind: account.Adult, Email: "a@example.test", Name: "A"}
	b := &account.Account{Kind: account.Adult, Email: "b@example.test", Name: "B"}
	for _, x := range []*account.Account{a, b} {
		if err := account.New(d).Create(x, nil); err != nil {
			t.Fatal(err)
		}
	}
	r := homerow.New(d)
	defaults := []homerow.Row{{Kind: "next_up", Enabled: true}, {Kind: "on_now", Enabled: true}, {Kind: "occasion", Enabled: true},
		{Kind: "recently_added", Enabled: true}, {Kind: "new_videos", Enabled: true}}
	if got, err := r.List(a.ID); err != nil || !slices.Equal(got, defaults) {
		t.Fatalf("nothing stored is every row on, in Home's order: %v %v", got, err)
	}

	mine := []homerow.Row{{Kind: "new_videos", Enabled: true}, {Kind: "occasion", Enabled: false}, {Kind: "next_up", Enabled: true},
		{Kind: "recently_added", Enabled: false}, {Kind: "on_now", Enabled: true}}
	if err := r.Replace(a.ID, mine); err != nil {
		t.Fatal(err)
	}
	if got, err := r.List(a.ID); err != nil || !slices.Equal(got, mine) {
		t.Fatalf("stored: %v %v", got, err)
	}
	if got, err := r.List(b.ID); err != nil || !slices.Equal(got, defaults) {
		t.Fatalf("another profile keeps the defaults: %v %v", got, err)
	}

	// A row the profile stored nothing for, as one added later, follows the
	// stored ones in Home's order, on.
	if err := r.Replace(a.ID, []homerow.Row{{Kind: "recently_added", Enabled: false}, {Kind: "next_up", Enabled: true}}); err != nil {
		t.Fatal(err)
	}
	want := []homerow.Row{{Kind: "recently_added", Enabled: false}, {Kind: "next_up", Enabled: true}, {Kind: "on_now", Enabled: true},
		{Kind: "occasion", Enabled: true}, {Kind: "new_videos", Enabled: true}}
	if got, err := r.List(a.ID); err != nil || !slices.Equal(got, want) {
		t.Fatalf("partly stored: %v %v", got, err)
	}
	if err := r.Replace(a.ID, nil); err != nil {
		t.Fatal(err)
	}
	if got, err := r.List(a.ID); err != nil || !slices.Equal(got, defaults) {
		t.Fatalf("an empty list is the defaults: %v %v", got, err)
	}

	for _, bad := range [][]homerow.Row{{{Kind: "continue_watching", Enabled: true}}, {{Kind: "trending", Enabled: true}}} {
		if err := r.Replace(a.ID, bad); err == nil {
			t.Errorf("%v stored", bad)
		}
	}
	if err := r.Replace(uid.N(999), mine); !errors.Is(err, db.ErrReference) {
		t.Fatalf("an unknown profile: %v", err)
	}
	if err := account.New(d).Delete(a.ID); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := d.QueryRow(`SELECT count(*) FROM home_row`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("a deleted profile's rows remain: %d %v", n, err)
	}
}
