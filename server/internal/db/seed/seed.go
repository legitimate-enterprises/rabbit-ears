// Package seed writes the rows tests need before the behavior they test,
// failing the test on any error. Internal tests of the packages it imports
// cannot use it.
package seed

import (
	"strings"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/household"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/library"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// Must fails the test on err.
func Must(t testing.TB, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// Adult creates an adult account with email, named for its local part.
func Adult(t testing.TB, d db.DBTX, email string) *account.Account {
	t.Helper()
	name, _, _ := strings.Cut(email, "@")
	a := &account.Account{Kind: account.Adult, Email: email, Name: name, PasswordHash: "x"}
	Must(t, account.New(d).Create(a, nil))
	return a
}

// Household creates a household owned by adult.
func Household(t testing.TB, d db.DBTX, adult uid.ID) *household.Household {
	t.Helper()
	h := &household.Household{Name: "Home", AdultID: adult}
	Must(t, household.New(d).Create(h, nil))
	return h
}

// Library creates a library of kind.
func Library(t testing.TB, d db.DBTX, kind string) *library.Library {
	t.Helper()
	l := &library.Library{Name: kind, Kind: kind}
	Must(t, library.New(d).Create(l, nil))
	return l
}

// Movie creates a movie titled title in library lib.
func Movie(t testing.TB, d db.DBTX, lib uid.ID, title string) *item.Item {
	t.Helper()
	m := &item.Item{LibraryID: lib, Kind: item.Movie, ParsedTitle: title}
	Must(t, item.New(d).Create(m))
	return m
}
