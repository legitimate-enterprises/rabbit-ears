package httpapi_test

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func (e *env) offers(token string) api.ProfileOfferList {
	e.t.Helper()
	var l api.ProfileOfferList
	e.expect(200, "GET", "/household/offers", token, nil, &l)
	return l
}

func (e *env) offer(want int, token string, profile uid.ID, email string) api.OutgoingProfileOffer {
	e.t.Helper()
	var o api.OutgoingProfileOffer
	e.expect(want, "POST", "/household/offers", token, map[string]any{"profileId": profile, "email": email}, &o)
	return o
}

func heardHousehold(evs []api.Event) bool {
	return slices.ContainsFunc(evs, func(ev api.Event) bool { return ev.Kind == api.EventKindHousehold })
}

// A household's devices hear of a profile put into it or taken out.
func TestAHouseholdHearsOfProfilesComingAndGoing(t *testing.T) {
	e := newEnv(t)
	k := e.kid(e.admin, "Rex")
	c := e.cursor(e.plain.token)
	e.putIn(k.Id, e.plain.household)
	if !heardHousehold(e.heard(e.plain.token, &c, "&kinds=household")) {
		t.Fatal("not told of a profile put in")
	}
	e.expect(204, "DELETE", "/profiles/"+itoa(k.Id), e.plain.token, nil, nil)
	if !heardHousehold(e.heard(e.plain.token, &c, "&kinds=household")) {
		t.Fatal("not told of a profile gone")
	}
}

// An offer goes when its kid leaves the offering household or is made an
// adult.
func TestAnOfferGoesWithTheKidsPlaceInTheHousehold(t *testing.T) {
	e := newEnv(t)
	third := e.adult("third@example.test", false)
	zed, ada := e.kid(e.plain, "Zed"), e.kid(e.plain, "Ada")
	e.putIn(zed.Id, third.household)
	e.offer(202, e.plain.token, zed.Id, e.admin.account.Email)
	e.offer(202, e.plain.token, ada.Id, e.admin.account.Email)
	e.expect(204, "DELETE", memberPath(e.plain.household, zed.Id), e.admin.token, nil, nil)
	e.expect(201, "POST", "/profiles/"+itoa(ada.Id)+"/make-adult", e.plain.token, map[string]any{"email": "ada@example.test"}, nil)
	if got := e.offers(e.admin.token); len(got.Incoming) != 0 {
		t.Fatalf("offers outlived the kid's place: %+v", got.Incoming)
	}
}

// An adult offers a profile of their household to whoever holds an email,
// from any device; the adult who holds it alone accepts it into their own
// household, and both hear of it.
func TestAnAdultOffersAProfileByEmail(t *testing.T) {
	e := newEnv(t)
	plain, admin, to := e.plain.account.ID, e.admin.account.ID, e.admin.account.Email
	mia := e.kid(e.plain, "Mia")
	e.expect(403, "GET", "/household/offers", e.kidDevice(e.plain, mia.Id), nil, nil)
	cy := e.member(e.plain, "Cy", "cy@example.test")
	guest := e.adult("guest@example.test", false)
	e.putIn(guest.account.ID, e.plain.household)
	e.offer(403, e.plain.token, guest.account.ID, to)
	var inv api.HouseholdInvite
	e.expect(201, "POST", "/household/adults", e.plain.token, map[string]any{"name": "Dee", "email": "dee@example.test"}, &inv)
	e.offer(409, e.plain.token, inv.Account.Id, to)
	e.offer(404, e.plain.token, admin, to)

	theirs, ours := e.cursor(e.admin.token), e.cursor(cy.token)
	tv, _ := e.secondDevice(e.plain, "TV", "roku")
	o := e.offer(202, tv, mia.Id, " "+to+" ")
	if o.ProfileName != "Mia" || o.ProfileKind != api.Kid || o.FromProfileId != plain || o.Email != to {
		t.Fatalf("%+v", o)
	}
	if !heardHousehold(e.heard(e.admin.token, &theirs, "&kinds=household")) || !heardHousehold(e.heard(cy.token, &ours, "&kinds=household")) {
		t.Fatal("both sides hear of an offer")
	}
	if again := e.offer(202, cy.token, mia.Id, to); again != o {
		t.Fatalf("a second offer of a profile to an email answers the first: %+v", again)
	}
	in := e.offers(e.admin.token)
	if len(in.Incoming) != 1 || len(in.Outgoing) != 0 {
		t.Fatalf("incoming to the adult offered to: %+v", in)
	}
	if got := in.Incoming[0]; got.Id != o.Id || got.ProfileName != "Mia" || got.HouseholdId != e.plain.household.ID ||
		got.HouseholdName != e.plain.household.Name || got.FromProfileId != plain {
		t.Fatalf("%+v", got)
	}
	if got := e.offers(cy.token); len(got.Incoming) != 0 || !slices.Equal(got.Outgoing, []api.OutgoingProfileOffer{o}) {
		t.Fatalf("outgoing to the offering household's adults: %+v", got)
	}
	e.expect(404, "POST", "/household/offers/"+itoa(o.Id)+"/accept", e.plain.token, nil, nil)
	e.expect(204, "POST", "/household/offers/"+itoa(o.Id)+"/accept", e.admin.token, nil, nil)
	if !slices.Contains(profileIDs(e, e.admin.token), mia.Id) || !slices.Contains(profileIDs(e, e.plain.token), mia.Id) {
		t.Fatal("an accepted kid stands in both households")
	}
	e.expect(404, "POST", "/household/offers/"+itoa(o.Id)+"/accept", e.admin.token, nil, nil)
	if got := e.offers(e.plain.token); len(got.Outgoing) != 0 {
		t.Fatalf("an accepted offer goes: %+v", got)
	}

	self := e.offer(202, e.plain.token, plain, to)
	e.expect(204, "DELETE", "/household/offers/"+itoa(self.Id), cy.token, nil, nil)
	if got := e.offers(e.admin.token); len(got.Incoming) != 0 {
		t.Fatalf("a withdrawn offer goes: %+v", got)
	}
	self = e.offer(202, e.plain.token, plain, to)
	e.expect(204, "POST", "/household/offers/"+itoa(self.Id)+"/accept", e.admin.token, nil, nil)
	var p api.Account
	e.expect(200, "GET", "/profiles/"+itoa(plain), e.admin.token, nil, &p)
	if p.Present == nil || !*p.Present {
		t.Fatalf("an accepted adult is present: %+v", p)
	}
}

// What the offering household reads of an offer is the same whoever holds
// the email, whatever they do short of accepting.
func TestAnOfferSaysNothingOfWhoHoldsTheEmail(t *testing.T) {
	e := newEnv(t)
	mia := e.kid(e.plain, "Mia")
	e.putIn(mia.Id, e.admin.household)
	shape := func(o api.OutgoingProfileOffer) api.OutgoingProfileOffer {
		o.Id, o.Email, o.CreatedAt, o.ExpiresAt = uid.ID{}, "", time.Time{}, time.Time{}
		return o
	}
	nobody := e.offer(202, e.plain.token, mia.Id, "nobody@example.test")
	held := e.offer(202, e.plain.token, mia.Id, e.admin.account.Email)
	own := e.offer(202, e.plain.token, mia.Id, e.plain.account.Email)
	if shape(nobody) != shape(held) || shape(nobody) != shape(own) {
		t.Fatalf("the answers differ: %+v %+v %+v", nobody, held, own)
	}
	if got := e.offers(e.plain.token); len(got.Incoming) != 0 || len(got.Outgoing) != 3 {
		t.Fatalf("an offer to the sender's own email is not received: %+v", got)
	}
	e.expect(409, "POST", "/household/offers/"+itoa(held.Id)+"/accept", e.admin.token, nil, nil)
	c := e.cursor(e.plain.token)
	e.expect(204, "DELETE", "/household/offers/"+itoa(held.Id), e.admin.token, nil, nil)
	if got := e.offers(e.admin.token); len(got.Incoming) != 0 {
		t.Fatalf("a declined offer leaves the decliner's list: %+v", got)
	}
	e.expect(404, "DELETE", "/household/offers/"+itoa(held.Id), e.admin.token, nil, nil)
	if got := e.offers(e.plain.token); len(got.Outgoing) != 3 {
		t.Fatalf("a decline shows in the offering household: %+v", got)
	}
	if heardHousehold(e.heard(e.plain.token, &c, "&kinds=household")) {
		t.Fatal("the offering household hears of a decline")
	}
	if again := e.offer(202, e.plain.token, mia.Id, e.admin.account.Email); again != held {
		t.Fatalf("a declined offer is sent anew: %+v", again)
	}
}

// Offers expire and are limited as friend requests are.
func TestOffersExpireAndAreLimited(t *testing.T) {
	e := newEnv(t)
	now := time.Now().UTC()
	e.svc.Offers.Now = func() time.Time { return now }
	mia := e.kid(e.plain, "Mia")
	o := e.offer(202, e.plain.token, mia.Id, e.admin.account.Email)
	if !o.ExpiresAt.Equal(o.CreatedAt.Add(service.FriendRequestLife)) {
		t.Fatalf("%+v", o)
	}
	for i := 1; i < service.FriendRequestsPerDay; i++ {
		e.offer(202, e.plain.token, mia.Id, e.admin.account.Email)
	}
	e.offer(429, e.plain.token, mia.Id, e.admin.account.Email)
	now = now.Add(service.FriendRequestLife)
	if got := e.offers(e.admin.token); len(got.Incoming) != 0 {
		t.Fatalf("an expired offer is received: %+v", got)
	}
	if got := e.offers(e.plain.token); len(got.Outgoing) != 0 {
		t.Fatalf("an expired offer is listed: %+v", got)
	}
	e.expect(404, "POST", "/household/offers/"+itoa(o.Id)+"/accept", e.admin.token, nil, nil)
	if n, err := e.svc.Offers.Expire(); err != nil || n != 1 {
		t.Fatalf("expired %d, %v", n, err)
	}
}

// A household's devices hear of a kid added or edited, as a lowered
// ceiling, so a kid's open device reads its profile again.
func TestAHouseholdHearsOfAKidAddedOrEdited(t *testing.T) {
	e := newEnv(t)
	c := e.cursor(e.plain.token)
	k := e.kid(e.plain, "Rex")
	if !heardHousehold(e.heard(e.plain.token, &c, "&kinds=household")) {
		t.Fatal("not told of a kid added")
	}
	e.expect(200, "PUT", "/profiles/"+itoa(k.Id), e.plain.token, map[string]any{"name": "Rex", "birthday": "2018-05-01", "movieCeiling": "G", "tvCeiling": "TV-Y"}, nil)
	if !heardHousehold(e.heard(e.plain.token, &c, "&kinds=household")) {
		t.Fatal("not told of a kid edited")
	}
	e.expect(200, "PUT", "/accounts/"+itoa(k.Id), e.admin.token, map[string]any{"name": "Rex", "kind": "kid", "movieCeiling": "PG", "tvCeiling": "TV-Y"}, nil)
	if !heardHousehold(e.heard(e.plain.token, &c, "&kinds=household")) {
		t.Fatal("not told of an admin's edit of a kid")
	}
}

// A profile's other devices hear that it now hides kids' content, a preference kept per profile.
func TestAHouseholdHearsOfAProfileHidingKidsContent(t *testing.T) {
	e := newEnv(t)
	c := e.cursor(e.plain.token)
	e.expect(200, "PUT", "/profiles/"+itoa(e.plain.account.ID)+"/preferences", e.plain.token, map[string]any{"hideKidsContent": true}, nil)
	if !heardHousehold(e.heard(e.plain.token, &c, "&kinds=household")) {
		t.Fatal("not told of the preference")
	}
}

// An offer reaches the receiver's households alone, as an incoming row
// naming them with cards of its sender and its profile; a decline reaches
// them alone too.
func TestAnOfferReachesOnlyItsReceiver(t *testing.T) {
	e := synced(t)
	r := e.adult("r@example.test", false)
	third := e.adult("third@example.test", false)
	mia := e.kid(e.plain, "Mia")
	before := e.replicaRows(third.token)
	var o api.OutgoingProfileOffer
	e.expect(202, "POST", "/household/offers", e.plain.token, map[string]any{"id": uid.N(4242), "profileId": mia.Id, "email": "R@Example.test"}, &o)
	if o.Id != uid.N(4242) {
		t.Fatalf("the client's id: %+v", o)
	}
	e.expect(400, "POST", "/household/offers", e.plain.token, map[string]any{"profileId": mia.Id, "email": "not an email"}, nil)
	if l := e.offers(third.token); len(l.Incoming)+len(l.Outgoing) != 0 {
		t.Fatalf("a third adult lists %+v", l)
	}
	hasPrefix := func(rows []string, p string) bool {
		return slices.ContainsFunc(rows, func(s string) bool { return strings.HasPrefix(s, p) })
	}
	card := func(rows []string, name string) bool {
		return slices.ContainsFunc(rows, func(s string) bool { return strings.HasPrefix(s, "account_card:") && strings.Contains(s, name) })
	}
	rows := e.replicaRows(r.token)
	if !hasPrefix(rows, "profile_offer_in:") || hasPrefix(rows, "profile_offer:") || !card(rows, e.plain.account.Name) || !card(rows, "Mia") {
		t.Fatalf("the receiver's replica %v", rows)
	}
	if s := e.replicaRows(e.plain.token); !hasPrefix(s, "profile_offer:") || hasPrefix(s, "profile_offer_in:") || card(s, r.account.Name) {
		t.Fatalf("the offering household's replica holds the receiver's side: %v", s)
	}
	e.expect(404, "DELETE", "/household/offers/"+itoa(o.Id), third.token, nil, nil)
	e.expect(404, "POST", "/household/offers/"+itoa(o.Id)+"/accept", third.token, nil, nil)
	sent := e.replicaRows(e.plain.token)
	e.expect(204, "DELETE", "/household/offers/"+itoa(o.Id), r.token, nil, nil)
	if !hasPrefix(e.replicaRows(r.token), "profile_offer_decline:") {
		t.Fatal("a decline does not reach the decliner's household")
	}
	if after := e.replicaRows(e.plain.token); !slices.Equal(after, sent) {
		t.Fatalf("a decline changed the offering household's replica: %v", minus(after, sent))
	}
	if after := e.replicaRows(third.token); !slices.Equal(after, before) {
		t.Fatalf("a third household's replica changed: %v", minus(after, before))
	}
}
