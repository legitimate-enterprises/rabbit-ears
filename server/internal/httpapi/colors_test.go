package httpapi_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/gravatar"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/httpapi"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func color(a api.Account) string {
	if a.Color == nil {
		return ""
	}
	return *a.Color
}

// Every profile carries a palette color the server picks; an adult sets
// their own, and any adult a kid's of the household.
func TestProfileColorsAndPreferences(t *testing.T) {
	e := newEnv(t)
	k := e.kid(e.plain, "Kid")
	var me api.Me
	e.expect(200, "GET", "/me", e.plain.token, nil, &me)
	if color(me.Account) != account.Palette[0] || len(me.Profiles) != 2 || color(me.Profiles[1]) != account.Palette[1] || color(k) != account.Palette[1] {
		t.Fatalf("%+v", me)
	}
	if me.Account.HideKidsContent == nil || *me.Account.HideKidsContent || me.Profiles[1].HideKidsContent != nil {
		t.Fatalf("an adult says whether they hide kids' content; a kid says nothing: %+v", me)
	}
	var k2 api.Account
	e.expect(201, "POST", "/profiles", e.plain.token, map[string]any{"name": "Two", "birthday": "2018-05-01", "color": "#6B2E5A"}, &k2)
	if color(k2) != "#6B2E5A" {
		t.Fatalf("%+v", k2)
	}
	e.expect(200, "PUT", "/profiles/"+itoa(k2.Id), e.plain.token, map[string]any{"name": "Two", "birthday": "2018-05-01"}, &k2)
	if color(k2) != "#6B2E5A" {
		t.Fatalf("replacing without a color keeps it: %+v", k2)
	}
	e.expect(400, "POST", "/profiles", e.plain.token, map[string]any{"name": "Bad", "birthday": "2018-05-01", "color": "#000000"}, nil)

	var got api.Account
	e.expect(200, "PUT", "/profiles/"+itoa(k.Id)+"/preferences", e.plain.token, map[string]any{"color": "#4A6B2E"}, &got)
	if color(got) != "#4A6B2E" || got.Id != k.Id {
		t.Fatalf("%+v", got)
	}
	e.expect(200, "PUT", "/profiles/"+itoa(e.plain.account.ID)+"/preferences", e.plain.token, map[string]any{"color": "#8A5A2B"}, &got)
	e.expect(200, "GET", "/profiles/"+itoa(e.plain.account.ID), e.plain.token, nil, &got)
	if color(got) != "#8A5A2B" || got.HideKidsContent == nil || *got.HideKidsContent {
		t.Fatalf("a color alone leaves hideKidsContent: %+v", got)
	}
	e.expect(400, "PUT", "/profiles/"+itoa(k.Id)+"/preferences", e.plain.token, map[string]any{"color": "#8a5a2b"}, nil)
	e.expect(400, "PUT", "/profiles/"+itoa(k.Id)+"/preferences", e.plain.token, map[string]any{"color": "#123456"}, nil)
	e.expect(403, "PUT", "/profiles/"+itoa(k.Id)+"/preferences", e.plain.token, map[string]any{"hideKidsContent": true}, nil)

	// Another adult of the household is theirs to set; a kid sets nothing.
	neighbor := e.neighbor(e.plain)
	e.expect(403, "PUT", "/profiles/"+itoa(e.plain.account.ID)+"/preferences", neighbor, map[string]any{"color": "#2E5B8A"}, nil)
	e.expect(200, "PUT", "/profiles/"+itoa(k.Id)+"/preferences", neighbor, map[string]any{"color": "#2E5B8A"}, nil)
	kidToken := e.kidDevice(e.plain, k.Id)
	e.expect(403, "PUT", "/profiles/"+itoa(k.Id)+"/preferences", kidToken, map[string]any{"color": "#3C4170"}, nil)
	e.expect(404, "PUT", "/profiles/"+itoa(e.admin.account.ID)+"/preferences", e.plain.token, map[string]any{"color": "#3C4170"}, nil)

	// A profile with no color stored shows the palette color its id picks.
	res, err := e.svc.Accounts.Repo().Get(k2.Id)
	must(t, err)
	res.Color = ""
	must(t, e.svc.Accounts.Repo().Update(res, nil))
	e.expect(200, "GET", "/profiles/"+itoa(k2.Id), e.plain.token, nil, &got)
	if color(got) != account.Palette[int(k2.Id[len(k2.Id)-1])%len(account.Palette)] {
		t.Fatalf("%+v", got)
	}
}

// With the gravatar setting on, an adult with a Gravatar has an avatarUrl
// the server answers from its own copy, also while the device is locked.
func TestGravatar(t *testing.T) {
	e := newEnv(t)
	sum := sha256.Sum256([]byte("plain@example.test"))
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path != "/avatar/"+hex.EncodeToString(sum[:]) {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte("\x89PNG\r\n\x1a\nplain"))
	}))
	t.Cleanup(srv.Close)
	c := gravatar.New(t.TempDir())
	c.Base, c.Client = srv.URL+"/avatar", srv.Client()
	e.svc.Avatars = c
	must(t, e.svc.Server.Save("Den"))
	k := e.kid(e.plain, "Kid")
	neighbor := e.neighbor(e.plain)

	var me api.Me
	e.expect(200, "GET", "/me", e.plain.token, nil, &me)
	if me.Account.AvatarUrl != nil || calls != 0 {
		t.Fatalf("off by default, and nothing is asked: %+v", me.Account)
	}
	avatar := "/profiles/" + itoa(e.plain.account.ID) + "/avatar"
	e.expect(404, "GET", avatar, e.plain.token, nil, nil)

	var set api.Settings
	e.expect(200, "PUT", "/settings", e.admin.token, map[string]any{"serverName": "Den", "gravatar": true}, &set)
	if set.Gravatar == nil || !*set.Gravatar {
		t.Fatalf("%+v", set)
	}
	e.expect(200, "PUT", "/settings", e.admin.token, map[string]any{"serverName": "Den"}, &set)
	if !*set.Gravatar {
		t.Fatal("absent keeps the setting")
	}
	e.expect(200, "GET", "/me", e.plain.token, nil, &me)
	if me.Account.AvatarUrl == nil || *me.Account.AvatarUrl != httpapi.BasePath+avatar {
		t.Fatalf("%+v", me.Account)
	}
	for _, p := range me.Profiles {
		if (p.AvatarUrl != nil) != (p.Id == e.plain.account.ID) {
			t.Fatalf("only the adult with a Gravatar has one: %+v", p)
		}
	}
	var page api.AccountPage
	e.expect(200, "GET", "/profiles", neighbor, nil, &page)
	if p := profileByID(page, e.plain.account.ID); p == nil || p.AvatarUrl == nil {
		t.Fatalf("%+v", page)
	}

	e.expect(204, "POST", "/me/lock", neighbor, nil, nil)
	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, e.url+avatar, http.NoBody)
	must(t, err)
	e.authorize(req, neighbor)
	res, err := http.DefaultClient.Do(req)
	must(t, err)
	body, _ := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if res.StatusCode != 200 || string(body) != "\x89PNG\r\n\x1a\nplain" || res.Header.Get("Content-Type") != "image/png" {
		t.Fatalf("%d %q %v", res.StatusCode, body, res.Header)
	}
	e.expect(404, "GET", "/profiles/"+itoa(k.Id)+"/avatar", e.plain.token, nil, nil)
	e.expect(404, "GET", "/profiles/"+itoa(e.admin.account.ID)+"/avatar", e.plain.token, nil, nil)
	if calls != 2 {
		t.Fatalf("each address is asked once: %d", calls)
	}
	e.expect(404, "GET", avatar, e.admin.token, nil, nil)
	e.makeFriends(e.plain.account.ID, e.admin.account.ID)
	e.expect(200, "GET", avatar, e.admin.token, nil, nil)

	e.expect(200, "PUT", "/settings", e.admin.token, map[string]any{"serverName": "Den", "gravatar": false}, nil)
	e.expect(404, "GET", avatar, e.plain.token, nil, nil)
	e.expect(200, "GET", "/me", e.plain.token, nil, &me)
	if me.Account.AvatarUrl != nil {
		t.Fatalf("%+v", me.Account)
	}
}

// Watch together members, friend requests and profile offers carry each
// person's color and, with a Gravatar, an avatarUrl the caller may fetch;
// a profile with no such tie to them stays unfetchable.
func TestAvatarsBeyondTheHousehold(t *testing.T) {
	e := newEnv(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("\x89PNG\r\n\x1a\nany"))
	}))
	t.Cleanup(srv.Close)
	c := gravatar.New(t.TempDir())
	c.Base, c.Client = srv.URL+"/avatar", srv.Client()
	e.svc.Avatars = c
	must(t, e.svc.Server.Save("Den"))
	e.expect(200, "PUT", "/settings", e.admin.token, map[string]any{"serverName": "Den", "gravatar": true}, nil)
	alice, bob, carol := e.adult("alice@example.test", false), e.adult("bob@example.test", false), e.adult("carol@example.test", false)
	dave, frank := e.adult("dave@example.test", false), e.adult("frank@example.test", false)
	e.makeFriends(alice.account.ID, bob.account.ID)
	avatar := func(u user) string { return "/profiles/" + itoa(u.account.ID) + "/avatar" }
	e.expect(200, "PUT", "/profiles/"+itoa(bob.account.ID)+"/preferences", bob.token, map[string]any{"color": "#6B2E5A"}, nil)
	colors := map[uid.ID]string{alice.account.ID: alice.account.ShownColor(), bob.account.ID: "#6B2E5A"}

	lib := e.library("movies")
	var w api.WatchTogether
	e.expect(201, "POST", "/watch-together", alice.token, map[string]any{"itemId": e.movie(lib, "Heat")}, &w)
	e.expect(200, "POST", "/watch-together/"+itoa(w.Id)+"/join", bob.token, nil, nil)
	e.expect(200, "GET", "/watch-together/"+itoa(w.Id), alice.token, nil, &w)
	for _, m := range w.Members {
		u := map[uid.ID]user{alice.account.ID: alice, bob.account.ID: bob}[m.AccountId]
		if m.Color == nil || *m.Color != colors[m.AccountId] || m.AvatarUrl == nil || *m.AvatarUrl != httpapi.BasePath+avatar(u) {
			t.Fatalf("%+v", m)
		}
	}
	e.expect(200, "GET", avatar(bob), alice.token, nil, nil)
	e.expect(200, "GET", avatar(alice), bob.token, nil, nil)
	e.expect(404, "GET", avatar(bob), carol.token, nil, nil)
	e.expect(404, "GET", avatar(alice), carol.token, nil, nil)
	// Friends no longer, both play on: each keeps a name and color, no picture.
	e.expect(204, "DELETE", "/friends/"+itoa(bob.account.ID), alice.token, nil, nil)
	e.expect(200, "GET", "/watch-together/"+itoa(w.Id), alice.token, nil, &w)
	if m := w.Members[1]; m.AccountId != bob.account.ID || m.Color == nil || *m.Color != colors[bob.account.ID] || m.AvatarUrl != nil || w.Members[0].AvatarUrl == nil {
		t.Fatalf("%+v", w.Members)
	}
	e.expect(404, "GET", avatar(bob), alice.token, nil, nil)

	e.expect(202, "POST", "/friend-requests", dave.token, map[string]any{"email": alice.account.Email}, nil)
	in := e.friendRequests(alice.token).Incoming
	if len(in) != 1 || in[0].FromColor != dave.account.ShownColor() || in[0].FromAvatarUrl == nil || *in[0].FromAvatarUrl != httpapi.BasePath+avatar(dave) {
		t.Fatalf("%+v", in)
	}
	e.expect(200, "GET", avatar(dave), alice.token, nil, nil)
	e.expect(404, "GET", avatar(dave), carol.token, nil, nil)
	e.expect(404, "GET", avatar(alice), dave.token, nil, nil)
	e.expect(204, "DELETE", "/friend-requests/"+itoa(in[0].Id), alice.token, nil, nil)
	e.expect(404, "GET", avatar(dave), alice.token, nil, nil)

	e.offer(202, frank.token, e.kid(frank, "Kid").Id, alice.account.Email)
	offers := e.offers(alice.token).Incoming
	if len(offers) != 1 || offers[0].FromAvatarUrl == nil || *offers[0].FromAvatarUrl != httpapi.BasePath+avatar(frank) {
		t.Fatalf("%+v", offers)
	}
	e.expect(200, "GET", avatar(frank), alice.token, nil, nil)
	e.expect(404, "GET", avatar(frank), carol.token, nil, nil)
	e.expect(404, "GET", avatar(alice), frank.token, nil, nil)
}

// Share candidates and shares carry each person's picture the owner may
// fetch, and no one else may; an admin's account list carries every adult's,
// which only an admin fetches, through the admin operation.
func TestAvatarsOfSharesAndAccounts(t *testing.T) {
	e := newEnv(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("\x89PNG\r\n\x1a\nany"))
	}))
	t.Cleanup(srv.Close)
	c := gravatar.New(t.TempDir())
	c.Base, c.Client = srv.URL+"/avatar", srv.Client()
	e.svc.Avatars = c
	must(t, e.svc.Server.Save("Den"))
	e.expect(200, "PUT", "/settings", e.admin.token, map[string]any{"serverName": "Den", "gravatar": true}, nil)
	alice, bob, carol := e.adult("alice@example.test", false), e.adult("bob@example.test", false), e.adult("carol@example.test", false)
	e.makeFriends(alice.account.ID, bob.account.ID)
	avatar := func(u user) string { return "/profiles/" + itoa(u.account.ID) + "/avatar" }

	var cands api.ShareCandidatePage
	e.expect(200, "GET", "/profiles/"+itoa(alice.account.ID)+"/share-candidates", alice.token, nil, &cands)
	if len(cands.Items) != 1 || cands.Items[0].ProfileId != bob.account.ID || cands.Items[0].AvatarUrl == nil ||
		*cands.Items[0].AvatarUrl != httpapi.BasePath+avatar(bob) {
		t.Fatalf("%+v", cands.Items)
	}
	var pl api.Playlist
	mine := "/profiles/" + itoa(alice.account.ID) + "/playlists"
	e.expect(201, "POST", mine, alice.token, map[string]any{"name": "Heat", "kind": "movies"}, &pl)
	var sh api.PlaylistShare
	e.expect(201, "POST", mine+"/"+itoa(pl.Id)+"/shares", alice.token, map[string]any{"profileId": bob.account.ID, "access": "read"}, &sh)
	var shares api.PlaylistSharePage
	e.expect(200, "GET", mine+"/"+itoa(pl.Id)+"/shares", alice.token, nil, &shares)
	for _, got := range []api.PlaylistShare{sh, shares.Items[0]} {
		if got.AvatarUrl == nil || *got.AvatarUrl != httpapi.BasePath+avatar(bob) {
			t.Fatalf("%+v", got)
		}
	}
	e.expect(200, "GET", avatar(bob), alice.token, nil, nil)
	e.expect(404, "GET", avatar(bob), carol.token, nil, nil)

	k := e.kid(e.plain, "Kid")
	var page api.AccountPage
	e.expect(200, "GET", "/accounts?limit=200", e.admin.token, nil, &page)
	for _, a := range page.Items {
		want := "/accounts/" + itoa(a.Id) + "/avatar"
		if a.Kind == api.Kid && a.AvatarUrl != nil || a.Id == carol.account.ID && (a.AvatarUrl == nil || *a.AvatarUrl != httpapi.BasePath+want) {
			t.Fatalf("%+v", a)
		}
	}
	e.expect(200, "GET", "/accounts/"+itoa(carol.account.ID)+"/avatar", e.admin.token, nil, nil)
	e.expect(404, "GET", "/accounts/"+itoa(k.Id)+"/avatar", e.admin.token, nil, nil)
	e.expect(403, "GET", "/accounts/"+itoa(carol.account.ID)+"/avatar", alice.token, nil, nil)
	e.expect(404, "GET", avatar(carol), e.admin.token, nil, nil)
}
