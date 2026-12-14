package httpapi_test

import (
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/getkin/kin-openapi/routers"
	"github.com/getkin/kin-openapi/routers/gorillamux"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/httpapi"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// A browser names its cookie after the port of the page's origin, so two
// servers on one host keep a cookie each.
const cookieName = "rabbit-ears-device-8477"

// cookieRuns holds the tests whose env sends the token of every request to
// an operation that takes the device cookie in the cookie, not the header.
var cookieRuns sync.Map

var specRouter = sync.OnceValues(func() (routers.Router, error) {
	doc, err := api.GetSpec()
	if err != nil {
		return nil, err
	}
	return gorillamux.NewRouter(doc)
})

func takesCookie(security openapi3.SecurityRequirements) bool {
	for _, req := range security {
		if _, ok := req["deviceCookie"]; ok {
			return true
		}
	}
	return false
}

// authorize sends token as the device's, in the cookie under a cookie run.
func (e *env) authorize(req *http.Request, token string) {
	e.t.Helper()
	if token == "" {
		return
	}
	if e.viaMedia && e.mediaAuthorize(req, token) {
		return
	}
	if e.viaCookie {
		r, err := specRouter()
		must(e.t, err)
		if route, _, err := r.FindRoute(req); err == nil && route.Operation.Security != nil && takesCookie(*route.Operation.Security) {
			req.Header.Set("Cookie", cookieName+"="+token)
			return
		}
	}
	req.Header.Set("Authorization", "Bearer "+token)
}

// cookie sends method path with the cookies given, each name=value, and no
// Authorization header.
func (e *env) cookie(method, path string, cookies ...string) (int, []byte) {
	e.t.Helper()
	req, err := http.NewRequest(method, e.url+path, nil)
	must(e.t, err)
	req.Header.Set("Cookie", strings.Join(cookies, "; "))
	res, err := http.DefaultClient.Do(req)
	must(e.t, err)
	defer func() { _ = res.Body.Close() }()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, b
}

// The header-based image cases, each fetching its images through the cookie
// alone: the same principal, so the same answers.
func TestImagesThroughTheCookie(t *testing.T) {
	for name, run := range map[string]func(*testing.T){
		"ItemArtworkFallsBackToAncestors":           TestItemArtworkFallsBackToAncestors,
		"ArtworkIsServedAtTheAddressTheDataCarries": TestArtworkIsServedAtTheAddressTheDataCarries,
		"EachObjectCarriesItsArtURL":                TestEachObjectCarriesItsArtURL,
		"Gravatar":                                  TestGravatar,
		"CollectionsForKids":                        TestCollectionsForKids,
		"MusicForKids":                              TestMusicForKids,
		"ArtistArtForKidsSkipsExplicitAlbums":       TestArtistArtForKidsSkipsExplicitAlbums,
		"PlaylistImageUpload":                       TestPlaylistImageUpload,
		"PlaylistImageIsTheOwners":                  TestPlaylistImageIsTheOwners,
		"PlaylistImageFromATitle":                   TestPlaylistImageFromATitle,
		"StationImage":                              TestStationImage,
		"PeopleCreditsSearchAndArtwork":             TestPeopleCreditsSearchAndArtwork,
	} {
		t.Run(name, func(t *testing.T) {
			cookieRuns.Store(t, true)
			t.Cleanup(func() { cookieRuns.Delete(t) })
			run(t)
		})
	}
}

// Only an operation the spec lets take the device cookie takes it; on every
// other the cookie is no token. A bad token or a locked device fares as it
// does in the header.
func TestTheCookieIsHonoredOnImagesOnly(t *testing.T) {
	e := newEnv(t)
	doc, err := api.GetSpec()
	must(t, err)
	locked, _, err := e.svc.Devices.Register(e.plain.account.ID, e.plain.household.ID, "Tablet", "web")
	must(t, err)
	e.expect(204, "POST", "/me/lock", locked, nil, nil)
	as := func(token string) string { return cookieName + "=" + token }
	n := 0
	for path, item := range doc.Paths.Map() {
		concrete := pathParam.ReplaceAllStringFunc(path, func(string) string { return uid.N(999).String() })
		for method, op := range item.Operations() {
			sec := doc.Security
			if op.Security != nil {
				sec = *op.Security
			}
			if len(sec) == 0 {
				continue
			}
			status, raw := e.cookie(method, concrete, as(e.admin.token))
			if !takesCookie(sec) {
				if status != http.StatusUnauthorized {
					t.Errorf("%s %s with only the cookie = %d %s", method, path, status, raw)
				}
				continue
			}
			n++
			if status == http.StatusUnauthorized {
				t.Errorf("%s %s refused the cookie: %s", method, path, raw)
			}
			if status, _ := e.cookie(method, concrete, as("bogus")); status != http.StatusUnauthorized {
				t.Errorf("%s %s with a bad cookie = %d", method, path, status)
			}
			if op.Extensions["x-while-locked"] != true {
				status, raw := e.cookie(method, concrete, as(locked))
				if status != http.StatusForbidden || errorCode(t, raw) != "device_locked" {
					t.Errorf("%s %s while locked = %d %s", method, path, status, raw)
				}
			}
		}
	}
	if n == 0 {
		t.Fatal("no operation takes the cookie")
	}
}

// An address any device may fetch, through the header or the cookie: the
// header decides when both come, and of several cookies, as a browser
// keeps one per server of its host, the one this server issued counts.
func TestTheHeaderDecidesOverTheCookie(t *testing.T) {
	e := newEnv(t)
	k := e.kid(e.plain, "Kid")
	kid := e.kidDevice(e.plain, k.Id)
	// An image only the adult is shown.
	owned := "/profiles/" + itoa(e.plain.account.ID) + "/playlists"
	var pl api.Playlist
	e.expect(201, "POST", owned, e.plain.token, map[string]any{"name": "Late Shows", "kind": "movies"}, &pl)
	e.upload(owned+"/"+itoa(pl.Id)+"/image", e.plain.token, pngOf(t, 64, 64), &pl)
	tagged := strings.TrimPrefix(*pl.ImageUrl, httpapi.BasePath)
	e.expect(403, "GET", tagged, kid, nil, nil)
	e.expect(200, "GET", tagged, e.plain.token, nil, nil)
	both := func(header, cookie string) int {
		req, err := http.NewRequest("GET", e.url+tagged, nil)
		must(t, err)
		req.Header.Set("Authorization", "Bearer "+header)
		req.Header.Set("Cookie", cookieName+"="+cookie)
		res, err := http.DefaultClient.Do(req)
		must(t, err)
		_ = res.Body.Close()
		return res.StatusCode
	}
	if s := both("bogus", e.plain.token); s != http.StatusUnauthorized {
		t.Errorf("a bad header with a good cookie = %d", s)
	}
	if s := both(kid, e.plain.token); s != http.StatusForbidden {
		t.Errorf("a kid's header with an adult's cookie = %d", s)
	}
	if s := both(e.plain.token, "bogus"); s == http.StatusUnauthorized {
		t.Errorf("a good header with a bad cookie = %d", s)
	}
	other := "rabbit-ears-device-8478=another-servers-token"
	if s, raw := e.cookie("GET", tagged, other, cookieName+"="+kid); s != http.StatusForbidden {
		t.Errorf("a kid's cookie beside another server's = %d %s", s, raw)
	}
	if s, _ := e.cookie("GET", tagged, other); s != http.StatusUnauthorized {
		t.Errorf("only another server's cookie = %d", s)
	}
	// So that one request cannot ask for many token lookups, only the first
	// few device cookies are tried.
	many := slices.Repeat([]string{other}, 4)
	if s, _ := e.cookie("GET", tagged, append(many, cookieName+"="+e.plain.token)...); s != http.StatusUnauthorized {
		t.Errorf("a fifth device cookie = %d", s)
	}
	if s, _ := e.cookie("GET", tagged, append(many[1:], cookieName+"="+e.plain.token)...); s != http.StatusOK {
		t.Errorf("a fourth device cookie = %d", s)
	}
}

func TestSignOutRevokesTheCookie(t *testing.T) {
	e := newEnv(t)
	avatar := cookieName + "=" + e.plain.token
	path := "/profiles/" + itoa(e.plain.account.ID) + "/avatar"
	if s, raw := e.cookie("GET", path, avatar); s != http.StatusNotFound {
		t.Fatalf("%d %s", s, raw)
	}
	e.expect(204, "POST", "/auth/sign-out", e.plain.token, nil, nil)
	if s, _ := e.cookie("GET", path, avatar); s != http.StatusUnauthorized {
		t.Fatalf("signed out: %d", s)
	}
}
