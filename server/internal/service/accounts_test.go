package service_test

import (
	"errors"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/dbtest"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
)

// LastAdmin counts only active admins among those going: a revoked or a
// pending admin, or an adult who is not one, takes none away.
func TestLastAdminCountsOnlyActiveAdminsGoing(t *testing.T) {
	s := service.New(dbtest.Open(t))
	adult := func(email string, admin bool, password string) *account.Account {
		a := &account.Account{Kind: account.Adult, Name: email, Email: email, PasswordHash: password, IsAdmin: admin}
		must(t, s.Accounts.Repo().Create(a, nil))
		return a
	}
	first, second := adult("a@example.test", true, "x"), adult("b@example.test", true, "x")
	plain, pending := adult("c@example.test", false, "x"), adult("d@example.test", true, "")
	now := time.Now().UTC()
	revoked := adult("e@example.test", true, "x")
	revoked.RevokedAt = &now
	must(t, s.Accounts.Repo().Update(revoked, nil))

	for _, c := range []struct {
		name string
		gone []*account.Account
		last bool
	}{
		{"one of two admins", []*account.Account{first}, false},
		{"both admins", []*account.Account{first, second}, true},
		{"both admins and others", []*account.Account{plain, first, pending, second, revoked}, true},
		{"no admin", []*account.Account{plain, pending, revoked}, false},
		{"none", nil, false},
	} {
		last, err := s.Accounts.LastAdmin(c.gone)
		if err != nil || last != c.last {
			t.Fatalf("%s: %v %v, want %v", c.name, last, err, c.last)
		}
		if err := s.Accounts.NotLastAdmin(c.gone...); c.last != errors.Is(err, service.ErrLastAdmin) || (!c.last && err != nil) {
			t.Fatalf("%s: NotLastAdmin %v", c.name, err)
		}
	}
}
