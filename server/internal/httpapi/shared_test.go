package httpapi_test

import (
	"slices"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/household"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// putIn puts a profile into another household as well, as an admin does.
func (e *env) putIn(profile uid.ID, h *household.Household) {
	e.t.Helper()
	e.expect(204, "PUT", memberPath(h, profile), e.admin.token, nil, nil)
}

func profileIDs(e *env, token string) []uid.ID {
	e.t.Helper()
	var page api.AccountPage
	e.expect(200, "GET", "/profiles", token, nil, &page)
	var out []uid.ID
	for _, a := range page.Items {
		out = append(out, a.Id)
	}
	return out
}

// A shared kid and a present adult are in Who's watching on the devices of
// every household they are in, and a device there can switch to them.
func TestASharedKidAppearsInBothHouseholdsWhosWatching(t *testing.T) {
	e := newEnv(t)
	k := e.kid(e.plain, "Mia")
	e.putIn(k.Id, e.admin.household)
	e.putIn(e.plain.account.ID, e.admin.household)
	for _, u := range []user{e.plain, e.admin} {
		if got := profileIDs(e, u.token); !slices.Contains(got, k.Id) {
			t.Fatalf("%s's household lists %v, not the kid", u.account.Name, got)
		}
	}
	if got := profileIDs(e, e.admin.token); !slices.Contains(got, e.plain.account.ID) {
		t.Fatalf("a present adult is not in Who's watching: %v", got)
	}
	if got := profileIDs(e, e.plain.token); slices.Contains(got, e.admin.account.ID) {
		t.Fatalf("the other household's adult is listed: %v", got)
	}
	var me api.Me
	e.expect(200, "GET", "/me", e.admin.token, nil, &me)
	if !slices.ContainsFunc(me.Profiles, func(a api.Account) bool { return a.Id == k.Id }) {
		t.Fatalf("getMe leaves the shared kid out: %+v", me.Profiles)
	}
	e.expect(204, "POST", "/profiles/"+itoa(k.Id)+"/unlock", e.admin.token, map[string]any{}, nil)
	e.expect(200, "GET", "/me", e.admin.token, nil, &me)
	if me.ActiveProfileId != k.Id {
		t.Fatalf("the admin's device acts as %v", me.ActiveProfileId)
	}
	e.expect(200, "GET", "/profiles/"+itoa(k.Id)+"/watch-state", e.admin.token, nil, nil)

	tablet, _ := e.secondDevice(e.admin, "Tablet", "web")
	e.expect(204, "POST", "/profiles/"+itoa(e.plain.account.ID)+"/unlock", tablet, map[string]any{}, nil)
	e.expect(200, "GET", "/me", tablet, nil, &me)
	if me.ActiveProfileId != e.plain.account.ID {
		t.Fatalf("a device of the household cannot switch to a present adult: %v", me.ActiveProfileId)
	}
}

// Profiles say how many households they are in and whether an adult is only
// present in the device's.
func TestProfilesSayTheyAreSharedOrPresent(t *testing.T) {
	e := newEnv(t)
	k := e.kid(e.plain, "Mia")
	if k.Households == nil || *k.Households != 1 || k.Present == nil || *k.Present {
		t.Fatalf("a new kid is in one household: %+v", k)
	}
	e.putIn(k.Id, e.admin.household)
	e.putIn(e.plain.account.ID, e.admin.household)
	type want struct {
		households int
		present    bool
	}
	check := func(as []api.Account, wants map[uid.ID]want) {
		t.Helper()
		for _, a := range as {
			w, ok := wants[a.Id]
			if !ok {
				continue
			}
			if a.Households == nil || *a.Households != w.households || a.Present == nil || *a.Present != w.present {
				t.Fatalf("%s: households %v present %v, want %+v", a.Name, a.Households, a.Present, w)
			}
			delete(wants, a.Id)
		}
		if len(wants) > 0 {
			t.Fatalf("not listed: %v", wants)
		}
	}
	var page api.AccountPage
	e.expect(200, "GET", "/profiles", e.admin.token, nil, &page)
	check(page.Items, map[uid.ID]want{k.Id: {2, false}, e.plain.account.ID: {2, true}, e.admin.account.ID: {1, false}})
	e.expect(200, "GET", "/profiles", e.plain.token, nil, &page)
	check(page.Items, map[uid.ID]want{k.Id: {2, false}, e.plain.account.ID: {2, false}})
	var me api.Me
	e.expect(200, "GET", "/me", e.admin.token, nil, &me)
	check(append(me.Profiles, me.Account), map[uid.ID]want{k.Id: {2, false}, e.plain.account.ID: {2, true}})
	var one api.Account
	e.expect(200, "GET", "/profiles/"+itoa(k.Id), e.admin.token, nil, &one)
	check([]api.Account{one}, map[uid.ID]want{k.Id: {2, false}})
}

// presentDevice signs u in on a device put in another household they are
// present in.
func (e *env) presentDevice(u user, h *household.Household) string {
	e.t.Helper()
	token, _, err := e.svc.Devices.Register(u.account.ID, h.ID, "Phone", "ios")
	must(e.t, err)
	return token
}

// An adult present in another household watches there but manages
// nothing of it; their own profile stays theirs.
func TestAPresentAdultManagesNothingThere(t *testing.T) {
	e := newEnv(t)
	m := e.movie(e.library("movies"), "Film")
	k := e.kid(e.admin, "Ned")
	e.putIn(e.plain.account.ID, e.admin.household)
	link := e.newLink()
	kid, self := "/profiles/"+itoa(k.Id), "/profiles/"+itoa(e.plain.account.ID)
	there := e.presentDevice(e.plain, e.admin.household)
	switched, _ := e.secondDevice(e.admin, "Tablet", "web")
	e.expect(204, "POST", self+"/unlock", switched, map[string]any{}, nil)
	for _, token := range []string{there, switched} {
		for _, r := range []struct {
			method, path string
			body         any
		}{
			{"POST", "/profiles", map[string]any{"name": "New", "birthday": "2018-05-01"}},
			{"PUT", kid, map[string]any{"name": "Renamed", "birthday": "2018-05-01"}},
			{"DELETE", kid, nil},
			{"PUT", kid + "/pin", map[string]any{"pin": "1234"}},
			{"DELETE", kid + "/pin", nil},
			{"PUT", kid + "/allowed-items/" + itoa(m), nil},
			{"DELETE", kid + "/allowed-items/" + itoa(m), nil},
			{"PUT", kid + "/preferences", map[string]any{"autoplay": false}},
			{"POST", kid + "/make-adult", map[string]any{"email": "ned@example.test"}},
			{"POST", "/household/adults", map[string]any{"name": "Dee", "email": "dee@example.test"}},
			{"PUT", "/household", map[string]any{"name": "Theirs"}},
			{"GET", "/household/device-links", nil},
			{"DELETE", "/household/device-links/" + itoa(uid.N(1)), nil},
			{"GET", "/link/" + link.Code, nil},
			{"POST", "/link/" + link.Code + "/approve", nil},
			{"POST", "/link/" + link.Code + "/deny", nil},
		} {
			if got, raw := e.do(r.method, r.path, token, r.body, nil); got != 403 {
				t.Fatalf("%s %s = %d, want 403: %s", r.method, r.path, got, raw)
			}
		}
	}
	e.expect(204, "PUT", self+"/pin", there, map[string]any{"pin": "1234"}, nil)
	e.expect(200, "PUT", self+"/preferences", there, map[string]any{"autoplay": false}, nil)
	e.expect(200, "PUT", self+"/watch-state/"+itoa(m), there, map[string]any{"watched": true}, nil)
	e.expect(201, "POST", "/profiles", e.plain.token, map[string]any{"name": "Own", "birthday": "2018-05-01"}, nil)
}

// Deleting a profile another household holds only takes it out of the
// device's; deleting it from its last household deletes it.
func TestDeletingASharedProfileOnlyTakesItOutOfTheHousehold(t *testing.T) {
	e := newEnv(t)
	k, l := e.kid(e.plain, "Mia"), e.kid(e.plain, "Leo")
	for _, id := range []uid.ID{k.Id, l.Id, e.plain.account.ID} {
		e.putIn(id, e.admin.household)
	}
	e.expect(204, "DELETE", "/profiles/"+itoa(k.Id), e.admin.token, nil, nil)
	if e.accountGone(k.Id) || slices.Contains(profileIDs(e, e.admin.token), k.Id) || !slices.Contains(profileIDs(e, e.plain.token), k.Id) {
		t.Fatal("the kid did not just leave the household it was deleted from")
	}
	e.expect(204, "DELETE", "/profiles/"+itoa(k.Id), e.plain.token, nil, nil)
	if !e.accountGone(k.Id) {
		t.Fatal("a kid deleted from its last household stays")
	}

	e.expect(204, "DELETE", "/profiles/"+itoa(l.Id), e.plain.token, nil, nil)
	if got := e.adminAccount(l.Id); got.HouseholdId == nil || *got.HouseholdId != e.admin.household.ID {
		t.Fatalf("the kid's other household is not its own now: %+v", got)
	}

	e.expect(204, "DELETE", "/profiles/"+itoa(e.plain.account.ID), e.admin.token, nil, nil)
	if slices.Contains(profileIDs(e, e.admin.token), e.plain.account.ID) {
		t.Fatal("a present adult removed is still there")
	}
	e.expect(200, "GET", "/me", e.plain.token, nil, nil)

	e.putIn(e.plain.account.ID, e.admin.household)
	there := e.presentDevice(e.plain, e.admin.household)
	e.expect(403, "DELETE", "/profiles/"+itoa(e.admin.account.ID), there, nil, nil)
	e.expect(204, "DELETE", "/profiles/"+itoa(e.plain.account.ID), there, nil, nil)
	e.expect(401, "GET", "/me", there, nil, nil)
	if e.accountGone(e.plain.account.ID) || slices.Contains(profileIDs(e, e.admin.token), e.plain.account.ID) {
		t.Fatal("a present adult did not just take themselves out")
	}
}

// Deleting a household, or the only adult of one, deletes everyone whose
// own household it is, with their places in other households; those it
// holds whose own household is another only leave it.
func TestDeletingAHouseholdDeletesThoseItIsHomeTo(t *testing.T) {
	for name, del := range map[string]func(e *env, owner user) []api.AccountDeletion{
		"an admin deletes the household": func(e *env, owner user) []api.AccountDeletion {
			e.expect(204, "DELETE", "/households/"+itoa(owner.household.ID), e.admin.token, nil, nil)
			return nil
		},
		"an admin deletes its owner": func(e *env, owner user) []api.AccountDeletion {
			e.expect(204, "DELETE", "/accounts/"+itoa(owner.account.ID), e.admin.token, nil, nil)
			return nil
		},
		"its owner deletes their account": func(e *env, owner user) []api.AccountDeletion {
			e.withPassword(owner)
			plan := e.deletion(owner.token)
			e.deleteSelf(204, owner.token, password)
			return []api.AccountDeletion{plan}
		},
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			owner := e.plain
			alone, shared := e.kid(owner, "Ivy"), e.kid(owner, "Ava")
			e.putIn(shared.Id, e.admin.household)
			e.putIn(e.admin.account.ID, owner.household)
			visiting := e.presentDevice(e.admin, owner.household)
			for _, plan := range del(e, owner) {
				if plan.Outcome != api.AccountDeletionOutcomeHousehold || !slices.Equal(plan.KidNames, []string{"Ivy", "Ava"}) {
					t.Fatalf("every kid it is home to is named: %+v", plan)
				}
			}
			for _, id := range []uid.ID{owner.account.ID, alone.Id, shared.Id} {
				if !e.accountGone(id) {
					t.Fatalf("%v outlived its own household", id)
				}
			}
			if e.accountGone(e.admin.account.ID) {
				t.Fatal("an adult whose own household is another was deleted")
			}
			if got := *e.adminAccount(e.admin.account.ID).HouseholdIds; !slices.Equal(got, []uid.ID{e.admin.household.ID}) {
				t.Fatalf("the present adult keeps only their own household: %v", got)
			}
			e.expect(401, "GET", "/me", visiting, nil, nil)
			if slices.Contains(profileIDs(e, e.admin.token), shared.Id) {
				t.Fatal("the shared kid stays in its other household")
			}
		})
	}
}

// A shared kid made an adult is an adult of the household that made them,
// and of no other.
func TestASharedKidMadeAnAdultLeavesTheirOtherHouseholds(t *testing.T) {
	e := newEnv(t)
	k := e.kid(e.plain, "Mia")
	e.putIn(k.Id, e.admin.household)
	e.expect(201, "POST", "/profiles/"+itoa(k.Id)+"/make-adult", e.admin.token, map[string]any{"email": "mia@example.test"}, nil)
	got := e.adminAccount(k.Id)
	if got.Kind != api.Adult || got.HouseholdId == nil || *got.HouseholdId != e.admin.household.ID ||
		!slices.Equal(*got.HouseholdIds, []uid.ID{e.admin.household.ID}) {
		t.Fatalf("not an adult of the household that made them alone: %+v", got)
	}
	if slices.Contains(profileIDs(e, e.plain.token), k.Id) {
		t.Fatal("still in their other household")
	}
}

// Signing in starts a device in the adult's own household and lists their
// others; the device moves to any of them and back.
func TestAnAdultInTwoHouseholdsMovesTheirDevice(t *testing.T) {
	e := newEnv(t)
	e.withPassword(e.plain)
	e.withPassword(e.admin)
	e.putIn(e.plain.account.ID, e.admin.household)
	signIn := func(email string) api.SignInResult {
		var res api.SignInResult
		e.expect(201, "POST", "/auth/sign-in", "", device("email", email, "password", password), &res)
		return res
	}
	res := signIn(e.plain.account.Email)
	want := []api.HouseholdChoice{{Id: e.plain.household.ID, Name: e.plain.household.Name}, {Id: e.admin.household.ID, Name: e.admin.household.Name}}
	if res.Households == nil || !slices.Equal(*res.Households, want) || res.Me.Household.Id != e.plain.household.ID {
		t.Fatalf("own household first, the device in it: %+v %+v", res.Households, res.Me.Household)
	}
	if other := signIn(e.admin.account.Email); other.Households != nil {
		t.Fatalf("one household lists none: %+v", other.Households)
	}

	moveTo := func(want int, token string, h uid.ID) {
		t.Helper()
		e.expect(want, "PUT", "/me/household", token, map[string]any{"householdId": h}, nil)
	}
	k := e.kid(e.plain, "Mia")
	e.expect(204, "POST", "/profiles/"+itoa(k.Id)+"/unlock", res.Token, map[string]any{}, nil)
	moveTo(403, res.Token, e.admin.household.ID)
	e.expect(204, "POST", "/profiles/"+itoa(e.plain.account.ID)+"/unlock", res.Token, map[string]any{}, nil)
	third := e.adult("third@example.test", false)
	moveTo(404, res.Token, third.household.ID)

	moveTo(204, res.Token, e.admin.household.ID)
	var me api.Me
	e.expect(200, "GET", "/me", res.Token, nil, &me)
	if me.Household.Id != e.admin.household.ID || me.ActiveProfileId != e.plain.account.ID || me.Account.Present == nil || !*me.Account.Present {
		t.Fatalf("not moved, as the adult, present: %+v", me)
	}
	if !slices.Contains(profileIDs(e, res.Token), e.admin.account.ID) || slices.Contains(profileIDs(e, res.Token), k.Id) {
		t.Fatal("the moved device does not show the household it is in")
	}
	e.expect(403, "POST", "/profiles", res.Token, map[string]any{"name": "New", "birthday": "2018-05-01"}, nil)
	moveTo(204, res.Token, e.plain.household.ID)
	e.expect(201, "POST", "/profiles", res.Token, map[string]any{"name": "New", "birthday": "2018-05-01"}, nil)
}

func (e *env) adminAccount(id uid.ID) api.Account {
	e.t.Helper()
	var a api.Account
	e.expect(200, "GET", "/accounts/"+itoa(id), e.admin.token, nil, &a)
	if a.HouseholdIds == nil {
		e.t.Fatalf("an admin's account has no householdIds: %+v", a)
	}
	return a
}

func memberPath(h *household.Household, id uid.ID) string {
	return "/households/" + itoa(h.ID) + "/members/" + itoa(id)
}

// An admin puts a profile into a household and takes it out again; a kid
// whose household lets it go moves to another it is in, and is never
// taken out of its last.
func TestAnAdminPutsAProfileIntoAHouseholdAndTakesItOut(t *testing.T) {
	e := newEnv(t)
	k := e.kid(e.plain, "Mia")
	into := memberPath
	e.expect(403, "PUT", into(e.admin.household, k.Id), e.plain.token, nil, nil)
	e.expect(404, "PUT", "/households/"+itoa(uid.N(999))+"/members/"+itoa(k.Id), e.admin.token, nil, nil)
	e.expect(404, "PUT", into(e.admin.household, uid.N(999)), e.admin.token, nil, nil)
	var inv api.HouseholdInvite
	e.expect(201, "POST", "/household/adults", e.plain.token, map[string]any{"name": "Dee", "email": "dee@example.test"}, &inv)
	e.expect(409, "PUT", into(e.admin.household, inv.Account.Id), e.admin.token, nil, nil)

	e.expect(204, "PUT", into(e.admin.household, k.Id), e.admin.token, nil, nil)
	e.expect(204, "PUT", into(e.admin.household, k.Id), e.admin.token, nil, nil)
	if got := *e.adminAccount(k.Id).HouseholdIds; !slices.Equal(got, []uid.ID{e.plain.household.ID, e.admin.household.ID}) {
		t.Fatalf("own household first, then the other: %v", got)
	}
	if !slices.Contains(profileIDs(e, e.admin.token), k.Id) {
		t.Fatal("the kid is not in the household it was put into")
	}

	tablet, _ := e.secondDevice(e.admin, "Tablet", "web")
	e.expect(204, "POST", "/profiles/"+itoa(k.Id)+"/unlock", tablet, map[string]any{}, nil)
	e.expect(204, "DELETE", into(e.admin.household, k.Id), e.admin.token, nil, nil)
	var me api.Me
	e.expect(200, "GET", "/me", tablet, nil, &me)
	if me.ActiveProfileId != e.admin.account.ID || me.Locked == nil || !*me.Locked {
		t.Fatalf("a device acting as a profile that left goes back to Who's watching: %+v", me)
	}
	if slices.Contains(profileIDs(e, e.admin.token), k.Id) {
		t.Fatal("the kid is still in the household it left")
	}
	e.expect(404, "DELETE", into(e.admin.household, k.Id), e.admin.token, nil, nil)
	e.expect(409, "DELETE", into(e.plain.household, k.Id), e.admin.token, nil, nil)

	e.expect(204, "PUT", into(e.admin.household, k.Id), e.admin.token, nil, nil)
	e.expect(204, "DELETE", into(e.plain.household, k.Id), e.admin.token, nil, nil)
	moved := e.adminAccount(k.Id)
	if moved.HouseholdId == nil || *moved.HouseholdId != e.admin.household.ID || !slices.Equal(*moved.HouseholdIds, []uid.ID{e.admin.household.ID}) {
		t.Fatalf("the kid's other household becomes its own: %+v", moved)
	}
	if slices.Contains(profileIDs(e, e.plain.token), k.Id) {
		t.Fatal("the kid is still in the household it left")
	}

	// A present adult's devices put in the household they leave sign out.
	e.expect(204, "PUT", into(e.admin.household, e.plain.account.ID), e.admin.token, nil, nil)
	there, _, err := e.svc.Devices.Register(e.plain.account.ID, e.admin.household.ID, "Phone", "ios")
	must(t, err)
	e.expect(204, "DELETE", into(e.admin.household, e.plain.account.ID), e.admin.token, nil, nil)
	e.expect(401, "GET", "/me", there, nil, nil)
	e.expect(200, "GET", "/me", e.plain.token, nil, nil)
}

// An admin moves a kid or a joined adult to another household as its own:
// it leaves the one it had, as leaving does, and is in the new one once.
// An owner, a pending adult and a revoked one stay where they are.
func TestAnAdminMovesAProfileToAnotherHousehold(t *testing.T) {
	e := newEnv(t)
	move := func(want int, token string, id uid.ID, to uid.ID) {
		e.t.Helper()
		e.expect(want, "PUT", "/accounts/"+itoa(id)+"/household", token, map[string]any{"householdId": to}, nil)
	}
	k := e.kid(e.plain, "Mia")
	e.putIn(k.Id, e.admin.household)
	tablet := e.kidDevice(e.plain, k.Id)
	move(403, e.plain.token, k.Id, e.admin.household.ID)
	move(404, e.admin.token, k.Id, uid.N(999))
	move(404, e.admin.token, uid.N(999), e.admin.household.ID)

	move(204, e.admin.token, k.Id, e.admin.household.ID)
	if got := e.adminAccount(k.Id); got.HouseholdId == nil || *got.HouseholdId != e.admin.household.ID ||
		!slices.Equal(*got.HouseholdIds, []uid.ID{e.admin.household.ID}) {
		t.Fatalf("the kid's own household is the new one alone: %+v", got)
	}
	var me api.Me
	e.expect(200, "GET", "/me", tablet, nil, &me)
	if me.ActiveProfileId == k.Id {
		t.Fatal("a device of the old household still acts as the kid")
	}
	if slices.Contains(profileIDs(e, e.plain.token), k.Id) || !slices.Contains(profileIDs(e, e.admin.token), k.Id) {
		t.Fatal("the kid did not move")
	}
	move(204, e.admin.token, k.Id, e.admin.household.ID)

	cy := e.member(e.plain, "Cy", "cy@example.test")
	move(204, e.admin.token, cy.account.ID, e.admin.household.ID)
	if got := e.adminAccount(cy.account.ID); got.HouseholdId == nil || *got.HouseholdId != e.admin.household.ID {
		t.Fatalf("the adult's own household is the new one: %+v", got)
	}
	e.expect(401, "GET", "/me", cy.token, nil, nil)

	move(409, e.admin.token, e.plain.account.ID, e.admin.household.ID)
	var inv api.HouseholdInvite
	e.expect(201, "POST", "/household/adults", e.plain.token, map[string]any{"name": "Dee", "email": "dee@example.test"}, &inv)
	move(409, e.admin.token, inv.Account.Id, e.admin.household.ID)
}

// An admin makes a kid of any household a pending adult of the kid's own
// household, which they join with the code; they leave the others.
func TestAnAdminMakesAnyKidAnAdult(t *testing.T) {
	e := newEnv(t)
	k := e.kid(e.plain, "Mia")
	e.putIn(k.Id, e.admin.household)
	tablet := e.kidDevice(e.plain, k.Id)
	path := "/accounts/" + itoa(k.Id) + "/make-adult"
	body := map[string]any{"email": "mia@example.test"}
	e.expect(403, "POST", path, e.plain.token, body, nil)
	e.expect(404, "POST", "/accounts/"+itoa(uid.N(999))+"/make-adult", e.admin.token, body, nil)

	var inv api.HouseholdInvite
	e.expect(201, "POST", path, e.admin.token, body, &inv)
	if inv.JoinCode.Code == "" || inv.Account.Kind != api.Adult {
		t.Fatalf("not a pending adult with a code: %+v", inv)
	}
	got := e.adminAccount(k.Id)
	if got.Kind != api.Adult || got.HouseholdId == nil || *got.HouseholdId != e.plain.household.ID ||
		!slices.Equal(*got.HouseholdIds, []uid.ID{e.plain.household.ID}) {
		t.Fatalf("not an adult of their own household alone: %+v", got)
	}
	e.expect(401, "GET", "/me", tablet, nil, nil)
	e.expect(409, "POST", path, e.admin.token, body, nil)
}
