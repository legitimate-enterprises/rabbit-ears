package httpapi_test

import (
	"slices"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

type homeSetting = api.HomeRowSetting

func setting(kind api.HomeRowSettingKind, on bool) homeSetting {
	return homeSetting{Kind: kind, Enabled: on}
}

var defaultHomeRows = []homeSetting{setting(api.HomeRowSettingKindNextUp, true), setting(api.HomeRowSettingKindOnNow, true),
	setting(api.HomeRowSettingKindOccasion, true), setting(api.HomeRowSettingKindRecentlyAdded, true),
	setting(api.HomeRowSettingKindNewVideos, true)}

func (e *env) homeRows(token string, profile uid.ID) []homeSetting {
	e.t.Helper()
	var a api.Account
	e.expect(200, "GET", "/profiles/"+itoa(profile), token, nil, &a)
	if a.HomeRows == nil {
		e.t.Fatal("no homeRows")
	}
	return *a.HomeRows
}

func TestHomeRowPreference(t *testing.T) {
	e := newEnv(t)
	tok := e.plain.token
	me := "/profiles/" + itoa(e.plain.account.ID)
	if got := e.homeRows(tok, e.plain.account.ID); !slices.Equal(got, defaultHomeRows) {
		t.Fatalf("a new profile has every row on in Home's order: %v", got)
	}
	var me1 api.Me
	e.expect(200, "GET", "/me", tok, nil, &me1)
	if me1.Account.HomeRows == nil || !slices.Equal(*me1.Account.HomeRows, defaultHomeRows) {
		t.Fatalf("getMe: %v", me1.Account.HomeRows)
	}

	mine := []homeSetting{setting(api.HomeRowSettingKindNewVideos, true), setting(api.HomeRowSettingKindOccasion, false),
		setting(api.HomeRowSettingKindRecentlyAdded, true), setting(api.HomeRowSettingKindOnNow, false),
		setting(api.HomeRowSettingKindNextUp, true)}
	var out api.Account
	e.expect(200, "PUT", me+"/preferences", tok, map[string]any{"homeRows": mine}, &out)
	if out.HomeRows == nil || !slices.Equal(*out.HomeRows, mine) {
		t.Fatalf("answered %v", out.HomeRows)
	}
	e.expect(200, "PUT", me+"/preferences", tok, map[string]any{"autoplay": false}, nil)
	if got := e.homeRows(tok, e.plain.account.ID); !slices.Equal(got, mine) {
		t.Fatalf("absent keeps them: %v", got)
	}
	e.expect(200, "PUT", me+"/preferences", tok, map[string]any{"homeRows": []homeSetting{setting(api.HomeRowSettingKindOnNow, false)}}, nil)
	want := append([]homeSetting{setting(api.HomeRowSettingKindOnNow, false)}, slices.DeleteFunc(slices.Clone(defaultHomeRows),
		func(s homeSetting) bool { return s.Kind == api.HomeRowSettingKindOnNow })...)
	if got := e.homeRows(tok, e.plain.account.ID); !slices.Equal(got, want) {
		t.Fatalf("a kind left out follows, on: %v", got)
	}
	e.expect(200, "PUT", me+"/preferences", tok, map[string]any{"homeRows": []any{}}, nil)
	if got := e.homeRows(tok, e.plain.account.ID); !slices.Equal(got, defaultHomeRows) {
		t.Fatalf("an empty list restores the defaults: %v", got)
	}
	for _, bad := range []any{
		[]any{map[string]any{"kind": "continue_watching", "enabled": true}},
		[]any{map[string]any{"kind": "trending", "enabled": true}},
		[]any{map[string]any{"kind": "on_now"}},
		[]homeSetting{setting(api.HomeRowSettingKindOnNow, true), setting(api.HomeRowSettingKindOnNow, false)},
	} {
		e.expect(400, "PUT", me+"/preferences", tok, map[string]any{"homeRows": bad}, nil)
	}

	k := e.kid(e.plain, "Kid")
	kp := "/profiles/" + itoa(k.Id) + "/preferences"
	e.expect(200, "PUT", kp, tok, map[string]any{"homeRows": []homeSetting{setting(api.HomeRowSettingKindNewVideos, false)}}, nil)
	kid := e.kidDevice(e.plain, k.Id)
	if got := e.homeRows(kid, k.Id); got[0] != setting(api.HomeRowSettingKindNewVideos, false) {
		t.Fatalf("an adult sets a kid's: %v", got)
	}
	e.expect(200, "PUT", kp, kid, map[string]any{"homeRows": []homeSetting{setting(api.HomeRowSettingKindNextUp, false)}}, nil)
	if got := e.homeRows(tok, k.Id); got[0] != setting(api.HomeRowSettingKindNextUp, false) || got[4] != setting(api.HomeRowSettingKindNewVideos, true) {
		t.Fatalf("a kid sets their own: %v", got)
	}
	e.expect(403, "PUT", me+"/preferences", kid, map[string]any{"homeRows": []any{}}, nil)
	e.expect(404, "PUT", "/profiles/"+itoa(e.admin.account.ID)+"/preferences", tok, map[string]any{"homeRows": []any{}}, nil)
}

// Home shows Continue watching first, then the rows the profile shows, in
// its order.
func TestHomeFollowsTheProfilesRows(t *testing.T) {
	e := newEnv(t)
	at := e.stationClock()
	films := e.library("movies")
	lantern := e.film(films, "Lantern", "2001-01-01", "PG")
	e.station("Nights", e.nightsPlaylist(map[uid.ID]int64{lantern: 90}))
	at(16, 10)
	tv := e.library("tv")
	_, ep := e.show(tv, "Alpha", "TV-PG")
	e.child(tv, *e.parentOf(ep), "episode", 2)
	e.mark(ep, true, 0)
	e.mark(lantern, false, 60000)
	e.expect(204, "PUT", "/occasions/"+christmasID+"/members/"+itoa(lantern), e.admin.token, nil, nil)
	e.youtubeLibrary()

	e.expect(200, "PUT", "/profiles/"+itoa(e.plain.account.ID)+"/preferences", e.plain.token, map[string]any{"homeRows": []homeSetting{
		setting(api.HomeRowSettingKindNewVideos, true), setting(api.HomeRowSettingKindOccasion, false),
		setting(api.HomeRowSettingKindRecentlyAdded, true), setting(api.HomeRowSettingKindNextUp, false),
	}}, nil)
	got := homeKinds(e.home(e.plain.token, e.plain.account.ID))
	want := []api.HomeRowKind{api.HomeRowKindContinueWatching, api.HomeRowKindNewVideos, api.HomeRowKindRecentlyAdded, api.HomeRowKindOnNow}
	if !slices.Equal(got, want) {
		t.Fatalf("rows %v, want %v", got, want)
	}
	// Asking for a row the profile turned off does not bring it back.
	var h api.Home
	e.expect(200, "GET", "/profiles/"+itoa(e.plain.account.ID)+"/home?date="+inSeason+"&rows=next_up&rows=on_now", e.plain.token, nil, &h)
	if got := homeKinds(h); !slices.Equal(got, []api.HomeRowKind{api.HomeRowKindOnNow}) {
		t.Fatalf("rows %v", got)
	}
}

// A client offline changes its Home rows in its replica and replays the
// write; the server stores it and the next pass carries the rows.
func TestHomeRowsReplay(t *testing.T) {
	e := newEnv(t)
	p := e.plain.account.ID
	a := action("setProfilePreferences", "PUT", "/profiles/"+itoa(p)+"/preferences", p,
		map[string]any{"homeRows": []homeSetting{setting(api.HomeRowSettingKindOnNow, false)}})
	a["touched"] = []any{touched("home_row", p.String(), "on_now")}
	e.accepted(e.plain, a)
	if got := e.homeRows(e.plain.token, p); got[0] != setting(api.HomeRowSettingKindOnNow, false) {
		t.Fatalf("replayed: %v", got)
	}
	if n := e.count(`SELECT count(*) FROM home_row WHERE account_id = ? AND kind = 'on_now' AND NOT enabled`, p); n != 1 {
		t.Fatalf("%d stored", n)
	}
}
