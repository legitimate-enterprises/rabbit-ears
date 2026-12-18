package apikey_test

import (
	"database/sql"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/rabbitears-media/server/server/internal/account"
	"github.com/rabbitears-media/server/server/internal/apikey"
	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/db/dbtest"
	"github.com/rabbitears-media/server/server/internal/uid"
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

func scopedFixture(t *testing.T) (*apikey.Repo, *apikey.Key, *account.Account, *sql.DB) {
	t.Helper()
	d := dbtest.Open(t)
	a := &account.Account{Kind: account.Adult, Email: "a@example.test", Name: "A", IsAdmin: true, PasswordHash: "x"}
	if err := account.New(d).Create(a, nil); err != nil {
		t.Fatal(err)
	}
	r := apikey.New(d)
	k := &apikey.Key{Name: "Ext", Access: apikey.Scoped, TokenHash: "h1", AccountID: a.ID, Operations: []string{"listItems", "getItem"}}
	if err := r.Create(k, &a.ID); err != nil {
		t.Fatal(err)
	}
	return r, k, a, d
}

func TestScopedKeyKeepsItsOperations(t *testing.T) {
	r, k, a, _ := scopedFixture(t)
	plain := &apikey.Key{Name: "Plain", Access: apikey.Read, TokenHash: "h2", AccountID: a.ID}
	if err := r.Create(plain, &a.ID); err != nil {
		t.Fatal(err)
	}
	g, err := r.Get(k.ID)
	if err != nil || !slices.Equal(g.Operations, []string{"getItem", "listItems"}) {
		t.Fatalf("%+v %v", g, err)
	}
	if g, err = r.Get(plain.ID); err != nil || g.Operations != nil {
		t.Fatalf("an unscoped key has operations: %+v %v", g, err)
	}
	list, err := r.List()
	if err != nil || len(list) != 2 {
		t.Fatalf("%d %v", len(list), err)
	}
	for _, l := range list {
		if l.ID == k.ID && !slices.Equal(l.Operations, []string{"getItem", "listItems"}) {
			t.Fatalf("list: %v", l.Operations)
		}
	}
	if g, err = r.ByTokenHash("h1"); err != nil || len(g.Operations) != 2 {
		t.Fatalf("by hash: %+v %v", g, err)
	}
	time.Sleep(5 * time.Millisecond)
	if err := r.SetOperations(k.ID, []string{"getItem"}, &a.ID); err != nil {
		t.Fatal(err)
	}
	h, err := r.Get(k.ID)
	if err != nil || !slices.Equal(h.Operations, []string{"getItem"}) || h.ModifiedBy == nil || *h.ModifiedBy != a.ID ||
		!h.ModifiedAt.After(g.ModifiedAt) {
		t.Fatalf("%+v %v", h, err)
	}
	if err := r.SetOperations(uid.New(), []string{"getItem"}, nil); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("unknown key: %v", err)
	}
}

func TestDeletingAKeyDeletesItsOperations(t *testing.T) {
	r, k, _, d := scopedFixture(t)
	if err := r.Delete(k.ID); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := d.QueryRow(`SELECT COUNT(*) FROM api_key_operation`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("%d rows left: %v", n, err)
	}
}

func TestRenameChangesOnlyTheNameAndAudit(t *testing.T) {
	r, k, a, _ := scopedFixture(t)
	time.Sleep(5 * time.Millisecond)
	if err := r.Rename(k.ID, "Renamed", &a.ID); err != nil {
		t.Fatal(err)
	}
	g, err := r.Get(k.ID)
	if err != nil || g.Name != "Renamed" || g.TokenHash != "h1" || !slices.Equal(g.Operations, []string{"getItem", "listItems"}) ||
		g.ModifiedBy == nil || *g.ModifiedBy != a.ID || !g.ModifiedAt.After(k.ModifiedAt) {
		t.Fatalf("%+v %v", g, err)
	}
	if err := r.Rename(uid.New(), "X", nil); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("unknown key: %v", err)
	}
}
