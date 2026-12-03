package apikey_test

import (
	"errors"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/apikey"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/dbtest"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func TestAPIKey(t *testing.T) {
	d := dbtest.Open(t)
	accounts := account.New(d)
	a := &account.Account{Kind: account.Adult, Email: "a@example.test", Name: "A", IsAdmin: true, PasswordHash: "x"}
	if err := accounts.Create(a, nil); err != nil {
		t.Fatal(err)
	}
	r := apikey.New(d)
	now := time.Now().UTC().Truncate(time.Millisecond)
	exp := now.Add(time.Hour)
	k := &apikey.Key{ID: uid.New(), Name: "Script", Access: apikey.Read, TokenHash: "h1", AccountID: a.ID, ExpiresAt: &exp}
	if err := r.Create(k, &a.ID); err != nil {
		t.Fatal(err)
	}
	if err := r.Create(&apikey.Key{ID: k.ID, Name: "Again", Access: apikey.Read, TokenHash: "h2", AccountID: a.ID}, &a.ID); !errors.Is(err, db.ErrConflict) {
		t.Fatalf("client id taken: %v", err)
	}
	if err := r.Create(&apikey.Key{Name: "Same", Access: apikey.Read, TokenHash: "h1", AccountID: a.ID}, &a.ID); !errors.Is(err, db.ErrConflict) {
		t.Fatalf("hash unique: %v", err)
	}
	if err := r.Create(&apikey.Key{Name: "Bad", Access: "owner", TokenHash: "h3", AccountID: a.ID}, &a.ID); err == nil {
		t.Fatal("access outside read, write and admin stored")
	}
	g, err := r.ByTokenHash("h1")
	if err != nil || g.ID != k.ID || g.Name != "Script" || g.Access != apikey.Read || g.AccountID != a.ID || !g.ExpiresAt.Equal(exp) ||
		g.CreatedBy == nil || *g.CreatedBy != a.ID || g.LastUsedAt != nil {
		t.Fatalf("%+v %v", g, err)
	}
	if g.Expired(now) || !g.Expired(exp) {
		t.Fatal("expiry is the first instant a key no longer works")
	}

	if err := r.Rotate(k.ID, "h4", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := r.ByTokenHash("h1"); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("old hash still found: %v", err)
	}
	if g, err = r.Get(k.ID); err != nil || g.TokenHash != "h4" || g.ModifiedBy != nil || !g.ExpiresAt.Equal(exp) || g.Name != "Script" {
		t.Fatalf("%+v %v", g, err)
	}

	if err := r.Touch(k.ID, now); err != nil {
		t.Fatal(err)
	}
	if g, _ = r.Get(k.ID); g.LastUsedAt == nil || !g.LastUsedAt.Equal(now) {
		t.Fatalf("last used %v", g.LastUsedAt)
	}

	other := &apikey.Key{Name: "Never", Access: apikey.Admin, TokenHash: "h5", AccountID: a.ID}
	if err := r.Create(other, &a.ID); err != nil || other.ID.IsZero() {
		t.Fatal(err)
	}
	list, err := r.List()
	if err != nil || len(list) != 2 {
		t.Fatalf("%d %v", len(list), err)
	}

	if err := r.Delete(k.ID); err != nil {
		t.Fatal(err)
	}
	if err := r.Delete(k.ID); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("second delete: %v", err)
	}
	if err := accounts.Delete(a.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Get(other.ID); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("a key outlived its account: %v", err)
	}
}
