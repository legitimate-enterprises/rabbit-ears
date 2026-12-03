package passwordreset_test

import (
	"errors"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/dbtest"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/passwordreset"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func TestReset(t *testing.T) {
	d := dbtest.Open(t)
	a := &account.Account{Kind: account.Adult, Email: "a@example.test", Name: "A", PasswordHash: "x"}
	if err := account.New(d).Create(a, nil); err != nil {
		t.Fatal(err)
	}
	r := passwordreset.New(d)
	now := time.Now().UTC().Truncate(time.Millisecond)
	first := &passwordreset.Reset{TokenHash: "h1", AccountID: a.ID, ExpiresAt: now.Add(time.Hour)}
	if err := r.Replace(first); err != nil || first.ID.IsZero() || !first.CreatedAt.Equal(first.ModifiedAt) {
		t.Fatalf("%+v %v", first, err)
	}
	if err := r.Replace(&passwordreset.Reset{TokenHash: "x", AccountID: uid.N(999), ExpiresAt: now}); !errors.Is(err, db.ErrReference) {
		t.Fatal(err)
	}
	if got, err := r.Find("h1", now); err != nil || got.AccountID != a.ID || !got.ExpiresAt.Equal(first.ExpiresAt) {
		t.Fatalf("%+v %v", got, err)
	}
	second := &passwordreset.Reset{TokenHash: "h2", AccountID: a.ID, ExpiresAt: now.Add(time.Hour)}
	if err := r.Replace(second); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Find("h1", now); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("a new reset leaves the earlier one usable: %v", err)
	}
	if _, err := r.Find("h2", second.ExpiresAt); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("found at the expiry instant: %v", err)
	}
	if _, err := r.Redeem("h2", second.ExpiresAt); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("redeemed at the expiry instant: %v", err)
	}
	if got, err := r.Redeem("h2", now); err != nil || got.AccountID != a.ID {
		t.Fatalf("%+v %v", got, err)
	}
	if _, err := r.Redeem("h2", now); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("second redeem must fail: %v", err)
	}
	if err := r.Replace(&passwordreset.Reset{TokenHash: "h3", AccountID: a.ID, ExpiresAt: now}); err != nil {
		t.Fatal(err)
	}
	if n, err := r.Expire(now.Add(-time.Millisecond)); err != nil || n != 0 {
		t.Fatalf("expired one not yet due: %d %v", n, err)
	}
	if n, err := r.Expire(now); err != nil || n != 1 {
		t.Fatalf("%d %v", n, err)
	}
}
