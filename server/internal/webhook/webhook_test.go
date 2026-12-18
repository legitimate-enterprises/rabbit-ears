package webhook_test

import (
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/rabbitears-media/server/server/internal/account"
	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/db/dbtest"
	"github.com/rabbitears-media/server/server/internal/uid"
	"github.com/rabbitears-media/server/server/internal/webhook"
)

func setup(t *testing.T) (*webhook.Repo, uid.ID, func() int) {
	t.Helper()
	d := dbtest.Open(t)
	a := &account.Account{Kind: account.Adult, Email: "a@example.test", Name: "A", IsAdmin: true, PasswordHash: "x"}
	if err := account.New(d).Create(a, nil); err != nil {
		t.Fatal(err)
	}
	kinds := func() (n int) {
		if err := d.QueryRow(`SELECT count(*) FROM webhook_kind`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	return webhook.New(d), a.ID, kinds
}

func TestWebhookRoundTrip(t *testing.T) {
	r, admin, kinds := setup(t)
	w := &webhook.Webhook{Name: "Hook", URL: "https://example.test/h", Secret: "whsec_a", Enabled: true, Kinds: []string{"library", "playback"},
		CreatedBy: &admin, ModifiedBy: &admin}
	if err := r.Create(w); err != nil || w.ID.IsZero() {
		t.Fatalf("%v %+v", err, w)
	}
	if err := r.Create(&webhook.Webhook{ID: w.ID, Name: "Again", URL: "https://example.test", Secret: "s"}); !errors.Is(err, db.ErrConflict) {
		t.Fatalf("id taken: %v", err)
	}
	if err := r.Create(&webhook.Webhook{Name: "", URL: "https://example.test", Secret: "s"}); err == nil {
		t.Fatal("empty name stored")
	}
	g, err := r.Get(w.ID)
	if err != nil || g.Name != "Hook" || g.URL != "https://example.test/h" || g.Secret != "whsec_a" || !g.Enabled ||
		!slices.Equal(g.Kinds, []string{"library", "playback"}) || g.LastAttemptAt != nil || g.LastStatus != nil || g.LastError != "" ||
		g.CreatedBy == nil || *g.CreatedBy != admin || g.CreatedAt.IsZero() {
		t.Fatalf("%+v %v", g, err)
	}
	if _, err := r.Get(uid.New()); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("missing: %v", err)
	}

	// Update replaces name, URL, enabled and kinds, and leaves the secret.
	g.Name, g.URL, g.Enabled, g.Kinds, g.Secret = "Renamed", "http://example.test/x", false, []string{"station"}, "ignored"
	if err := r.Update(g); err != nil {
		t.Fatal(err)
	}
	u, err := r.Get(w.ID)
	if err != nil || u.Name != "Renamed" || u.URL != "http://example.test/x" || u.Enabled || !slices.Equal(u.Kinds, []string{"station"}) || u.Secret != "whsec_a" {
		t.Fatalf("%+v %v", u, err)
	}
	if kinds() != 1 {
		t.Fatalf("%d kinds stored", kinds())
	}
	if err := r.Update(&webhook.Webhook{ID: uid.New(), Name: "x", URL: "http://x"}); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("update missing: %v", err)
	}

	if err := r.SetSecret(w.ID, "whsec_b", &admin); err != nil {
		t.Fatal(err)
	}
	if u, _ = r.Get(w.ID); u.Secret != "whsec_b" || u.ModifiedBy == nil || *u.ModifiedBy != admin {
		t.Fatalf("%+v", u)
	}

	at := time.Now().UTC().Truncate(time.Millisecond)
	if err := r.Record(w.ID, at, 500, "boom"); err != nil {
		t.Fatal(err)
	}
	if u, _ = r.Get(w.ID); u.LastAttemptAt == nil || !u.LastAttemptAt.Equal(at) || u.LastStatus == nil || *u.LastStatus != 500 || u.LastError != "boom" {
		t.Fatalf("%+v", u)
	}
	if err := r.Record(w.ID, at, 0, ""); err != nil {
		t.Fatal(err)
	}
	if u, _ = r.Get(w.ID); u.LastStatus == nil || *u.LastStatus != 0 || u.LastError != "" {
		t.Fatalf("status 0 is no answer, not unset: %+v", u)
	}

	if err := r.Delete(w.ID); err != nil {
		t.Fatal(err)
	}
	if kinds() != 0 {
		t.Fatalf("%d kinds outlived their webhook", kinds())
	}
	if err := r.Delete(w.ID); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("second delete: %v", err)
	}
}

func TestEnabledAndList(t *testing.T) {
	r, _, _ := setup(t)
	for i, on := range []bool{true, false, true} {
		w := &webhook.Webhook{Name: string(rune('a' + i)), URL: "https://example.test", Secret: "s", Enabled: on, Kinds: []string{"library"}}
		if err := r.Create(w); err != nil {
			t.Fatal(err)
		}
		time.Sleep(2 * time.Millisecond)
	}
	on, err := r.Enabled()
	if err != nil || len(on) != 2 || on[0].Name == "b" || on[1].Name == "b" || !slices.Equal(on[0].Kinds, []string{"library"}) {
		t.Fatalf("%v %v", on, err)
	}
	all, total, err := r.List(2, 0)
	if err != nil || total != 3 || len(all) != 2 || all[0].Name != "c" {
		t.Fatalf("newest first: %d %v %v", total, all, err)
	}
	rest, total, err := r.List(2, 2)
	if err != nil || total != 3 || len(rest) != 1 || rest[0].Name != "a" {
		t.Fatalf("%d %v %v", total, rest, err)
	}
}
