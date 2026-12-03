package offer_test

import (
	"errors"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/dbtest"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/household"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/offer"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func TestOffer(t *testing.T) {
	d := dbtest.Open(t)
	var ids []uid.ID
	for _, name := range []string{"a", "b", "kid"} {
		a := &account.Account{Kind: account.Adult, Email: name + "@example.test", Name: name}
		if err := account.New(d).Create(a, nil); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, a.ID)
	}
	from, to, kid := ids[0], ids[1], ids[2]
	h := &household.Household{Name: "Home", AdultID: from}
	if err := household.New(d).Create(h, nil); err != nil {
		t.Fatal(err)
	}
	r := offer.New(d)
	now := time.UnixMilli(1_700_000_000_000).UTC()
	life := time.Hour
	send := func(profile uid.ID, email string, at time.Time) *offer.Offer {
		t.Helper()
		o, err := r.Send(&offer.Offer{ProfileID: profile, HouseholdID: h.ID, FromID: from, Email: email, ExpiresAt: at.Add(life)}, at, nil)
		if err != nil || o.ID.IsZero() {
			t.Fatal(o, err)
		}
		return o
	}
	o := send(kid, "b@example.test", now)
	if again := send(kid, "B@Example.test", now.Add(time.Minute)); again.ID != o.ID || !again.CreatedAt.Equal(now) {
		t.Fatalf("a second offer of a profile to an email is the first: %+v", again)
	}
	if _, err := r.Send(&offer.Offer{ProfileID: kid, HouseholdID: uid.N(999), FromID: from, Email: "x@example.test"}, now, nil); !errors.Is(err, db.ErrReference) {
		t.Fatalf("an unknown household: %v", err)
	}
	send(from, "b@example.test", now)
	nobody := send(kid, "nobody@example.test", now)
	if got, err := r.Get(o.ID); err != nil || *got != *o {
		t.Fatalf("%+v %v", got, err)
	}
	if got, err := r.From(h.ID, now); err != nil || len(got) != 3 {
		t.Fatalf("%+v %v", got, err)
	}
	if got, err := r.Received(to, "B@example.test", now); err != nil || len(got) != 2 {
		t.Fatalf("the holder of the email receives them: %+v %v", got, err)
	}
	if got, _ := r.Received(from, "b@example.test", now); len(got) != 0 {
		t.Fatalf("never the sender: %+v", got)
	}
	if err := r.Decline(to, o.ID, now); err != nil {
		t.Fatal(err)
	}
	if err := r.Decline(to, o.ID, now); err != nil {
		t.Fatalf("declining twice: %v", err)
	}
	if got, _ := r.Received(to, "b@example.test", now); len(got) != 1 || got[0].ProfileID != from {
		t.Fatalf("a declined offer leaves the decliner's list: %+v", got)
	}
	if got, _ := r.From(h.ID, now); len(got) != 3 {
		t.Fatalf("and stays in the household's: %+v", got)
	}
	late := now.Add(life)
	if got, _ := r.From(h.ID, late); len(got) != 0 {
		t.Fatalf("expired offers are not listed: %+v", got)
	}
	if got, _ := r.Received(to, "b@example.test", late); len(got) != 0 {
		t.Fatalf("expired offers are not received: %+v", got)
	}
	if fresh := send(kid, "nobody@example.test", late); fresh.ID == nobody.ID {
		t.Fatal("an expired offer is replaced by a new one")
	}
	if n, err := r.Expire(late); err != nil || n != 2 {
		t.Fatalf("expired %d, %v", n, err)
	}
	if err := r.DeleteOf(kid, nil); err != nil {
		t.Fatal(err)
	}
	if got, _ := r.From(h.ID, late); len(got) != 0 {
		t.Fatalf("%+v", got)
	}
	if err := r.Delete(o.ID); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("deleted already: %v", err)
	}
}
