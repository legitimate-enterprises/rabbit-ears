package httpapi_test

import (
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func named(got *uid.ID, want uid.ID) bool { return got != nil && *got == want }

// me, listProfiles and listFriends name who last changed an account or
// household only to a profile that sees that person; an admin operation
// names them always.
func TestAccountAndHouseholdEditorsAreNamedOnlyToThoseWhoSeeThem(t *testing.T) {
	e := newEnv(t)
	admin, plain := e.admin.account.ID, e.plain.account.ID
	other := e.adult("other@example.test", false)
	e.befriend(e.plain, other)
	must(t, e.svc.Accounts.Repo().Update(e.plain.account, &admin))
	must(t, e.svc.Accounts.Repo().Update(other.account, &admin))
	must(t, e.svc.Households.Repo().Update(e.plain.household, &admin))

	var me api.Me
	e.expect(200, "GET", "/me", e.plain.token, nil, &me)
	if me.Account.ModifiedBy != nil || me.Household == nil || me.Household.ModifiedBy != nil || len(me.Profiles) != 1 || me.Profiles[0].ModifiedBy != nil {
		t.Fatalf("me names a stranger: %+v", me)
	}
	var page api.AccountPage
	e.expect(200, "GET", "/profiles", e.plain.token, nil, &page)
	if len(page.Items) != 1 || page.Items[0].ModifiedBy != nil {
		t.Fatalf("listProfiles names a stranger: %+v", page)
	}
	e.expect(200, "GET", "/friends", e.plain.token, nil, &page)
	if len(page.Items) != 1 || page.Items[0].Id != other.account.ID || page.Items[0].ModifiedBy != nil {
		t.Fatalf("listFriends names a stranger: %+v", page)
	}

	var a api.Account
	e.expect(200, "GET", "/accounts/"+itoa(plain), e.admin.token, nil, &a)
	var h api.Household
	e.expect(200, "GET", "/households/"+itoa(e.plain.household.ID), e.admin.token, nil, &h)
	if !named(a.ModifiedBy, admin) || !named(h.ModifiedBy, admin) {
		t.Fatalf("an admin operation hides the editor: %+v %+v", a, h)
	}

	must(t, e.svc.Accounts.Repo().Update(e.plain.account, &plain))
	must(t, e.svc.Households.Repo().Update(e.plain.household, &plain))
	must(t, e.svc.Accounts.Repo().Update(other.account, &other.account.ID))
	e.expect(200, "GET", "/me", e.plain.token, nil, &me)
	if !named(me.Account.ModifiedBy, plain) || !named(me.Household.ModifiedBy, plain) || !named(me.Profiles[0].ModifiedBy, plain) {
		t.Fatalf("me hides the profile itself: %+v", me)
	}
	e.expect(200, "GET", "/profiles", e.plain.token, nil, &page)
	if !named(page.Items[0].ModifiedBy, plain) {
		t.Fatalf("listProfiles hides the profile itself: %+v", page)
	}
	e.expect(200, "GET", "/friends", e.plain.token, nil, &page)
	if !named(page.Items[0].ModifiedBy, other.account.ID) {
		t.Fatalf("listFriends hides the friend: %+v", page)
	}
}

// getLibrary, listLibraries, getOccasion and listOccasions name who made a
// library, its folders or an occasion only to a profile that sees them.
func TestLibraryAndOccasionEditorsAreNamedOnlyToThoseWhoSeeThem(t *testing.T) {
	e := newEnv(t)
	admin := e.admin.account.ID
	boss := e.adult("boss@example.test", true)
	lib := e.library("movies")
	e.expect(201, "POST", "/libraries/"+itoa(lib)+"/folders", boss.token, map[string]any{"path": t.TempDir()}, nil)
	var occ api.Occasion
	e.expect(201, "POST", "/occasions", e.admin.token, map[string]any{"name": "Leap Day", "month": 2, "day": 29, "daysBefore": 0,
		"daysAfter": 0, "keywordIds": []int64{}}, &occ)

	var l api.Library
	e.expect(200, "GET", "/libraries/"+itoa(lib), e.plain.token, nil, &l)
	if l.CreatedBy != nil || l.ModifiedBy != nil {
		t.Fatalf("getLibrary names a stranger: %+v", l)
	}
	var libs api.LibraryPage
	e.expect(200, "GET", "/libraries", e.plain.token, nil, &libs)
	if len(libs.Items) != 1 || libs.Items[0].CreatedBy != nil {
		t.Fatalf("listLibraries names a stranger: %+v", libs)
	}
	e.expect(200, "GET", "/libraries/"+itoa(lib), e.admin.token, nil, &l)
	if !named(l.CreatedBy, admin) || len(l.Folders) != 1 || l.Folders[0].CreatedBy != nil || l.Folders[0].ModifiedBy != nil {
		t.Fatalf("getLibrary hides the admin itself, or names another household's admin: %+v", l)
	}
	var folders api.FolderPage
	e.expect(200, "GET", "/libraries/"+itoa(lib)+"/folders", e.admin.token, nil, &folders)
	if len(folders.Items) != 1 || !named(folders.Items[0].CreatedBy, boss.account.ID) {
		t.Fatalf("an admin operation hides the editor: %+v", folders)
	}

	var o api.Occasion
	e.expect(200, "GET", "/occasions/"+itoa(occ.Id), e.plain.token, nil, &o)
	if o.CreatedBy != nil || o.ModifiedBy != nil {
		t.Fatalf("getOccasion names a stranger: %+v", o)
	}
	var occs api.OccasionPage
	e.expect(200, "GET", "/occasions?limit=100", e.plain.token, nil, &occs)
	for _, v := range occs.Items {
		if v.CreatedBy != nil || v.ModifiedBy != nil {
			t.Fatalf("listOccasions names a stranger: %+v", v)
		}
	}
	e.expect(200, "GET", "/occasions/"+itoa(occ.Id), e.admin.token, nil, &o)
	if !named(o.CreatedBy, admin) {
		t.Fatalf("getOccasion hides the admin itself: %+v", o)
	}
}
