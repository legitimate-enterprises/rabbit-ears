package httpapi_test

import (
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/getkin/kin-openapi/openapi3"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/httpapi"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// The paths of the operations that take the media cookie, one cookie each.
var mediaPaths = []string{"/api/v2/accounts", "/api/v2/artwork", "/api/v2/profiles", "/api/v2/stations"}

// mediaRuns holds the tests whose env sends each token to an operation that
// takes the media cookie as that cookie.
var mediaRuns sync.Map

// mediaCookies sets token's media cookies and returns them.
func (e *env) mediaCookies(token string) []*http.Cookie {
	e.t.Helper()
	res, raw := e.raw("POST", "/auth/media-cookie", token)
	if res.StatusCode != http.StatusNoContent {
		e.t.Fatalf("createMediaCookie = %d %s", res.StatusCode, raw)
	}
	return res.Cookies()
}

// mediaCookie is token's media cookie for path, as a browser picks it.
func (e *env) mediaCookie(token, path string) string {
	e.t.Helper()
	for _, c := range e.mediaCookies(token) {
		if strings.HasPrefix(httpapi.BasePath+path, c.Path+"/") {
			return c.Name + "=" + c.Value
		}
	}
	e.t.Fatalf("no media cookie for %s", path)
	return ""
}

// mediaAuthorize sends token as its media cookie when req's operation takes
// it, and reports whether it did.
func (e *env) mediaAuthorize(req *http.Request, token string) bool {
	e.t.Helper()
	r, err := specRouter()
	must(e.t, err)
	route, _, err := r.FindRoute(req)
	if err != nil || route.Operation.Security == nil || !takesMedia(*route.Operation.Security) {
		return false
	}
	path := strings.TrimPrefix(req.URL.Path, httpapi.BasePath)
	req.Header.Set("Cookie", e.mediaCookie(token, path))
	return true
}

func takesMedia(sec openapi3.SecurityRequirements) bool {
	return slices.ContainsFunc(sec, func(req openapi3.SecurityRequirement) bool {
		_, ok := req["mediaCookie"]
		return ok
	})
}

// The header-based image cases, each fetching its images through the media
// cookie alone: the same principal, so the same answers, a kid's and
// another profile's refusals among them.
func TestImagesThroughTheMediaCookie(t *testing.T) {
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
		"HeaderDecidesOverTheCookie":                TestTheHeaderDecidesOverTheCookie,
	} {
		t.Run(name, func(t *testing.T) {
			mediaRuns.Store(t, true)
			t.Cleanup(func() { mediaRuns.Delete(t) })
			run(t)
		})
	}
}

// One HttpOnly, strict cookie per image path, for an hour, named after the
// port the page reached the server at; Secure once that address is https.
func TestTheMediaCookieIsSetForEachImagePath(t *testing.T) {
	e := newEnv(t)
	cs := e.mediaCookies(e.plain.token)
	port := e.url[strings.LastIndex(e.url[:len(e.url)-len(httpapi.BasePath)], ":")+1 : len(e.url)-len(httpapi.BasePath)]
	var paths []string
	for _, c := range cs {
		paths = append(paths, c.Path)
		if c.Name != "rabbit-ears-media-"+port || !c.HttpOnly || c.SameSite != http.SameSiteStrictMode || c.Secure ||
			c.MaxAge != 3600 || c.Domain != "" || c.Value == "" {
			t.Errorf("cookie %s", c.String())
		}
	}
	slices.Sort(paths)
	if !slices.Equal(paths, mediaPaths) {
		t.Errorf("paths %v", paths)
	}

	host := strings.TrimPrefix(e.url[:len(e.url)-len(httpapi.BasePath)], "http://")
	e.svc.PublicURL = "https://" + host
	for _, c := range e.mediaCookies(e.plain.token) {
		if !c.Secure || c.Name != "rabbit-ears-media-"+port {
			t.Errorf("by the https address: %s", c.String())
		}
	}
	e.svc.PublicURL = "https://media.example"
	req, err := http.NewRequest("POST", e.url+"/auth/media-cookie", nil)
	must(t, err)
	req.Host = "media.example"
	req.Header.Set("Authorization", "Bearer "+e.plain.token)
	res, err := http.DefaultClient.Do(req)
	must(t, err)
	_ = res.Body.Close()
	for _, c := range res.Cookies() {
		if !c.Secure || c.Name != "rabbit-ears-media" {
			t.Errorf("by an address without a port: %s", c.String())
		}
	}

	// It is the device's to ask for: not an API key's, not anonymously, not
	// through a cookie.
	key := e.key("admin", nil)
	e.expect(403, "POST", "/auth/media-cookie", key.Secret, nil, nil)
	e.expect(401, "POST", "/auth/media-cookie", "", nil, nil)
	if s, _ := e.cookie("POST", "/auth/media-cookie", cs[0].Name+"="+cs[0].Value); s != http.StatusUnauthorized {
		t.Errorf("through the media cookie = %d", s)
	}
}

// The cookie is refused when forged, expired, sent to an operation that is
// not an image, sent as a bearer token, or once its device is signed out,
// signed out by an admin, or its adult revoked.
func TestTheMediaCookieIsRefused(t *testing.T) {
	e := newEnv(t)
	avatar := "/profiles/" + itoa(e.plain.account.ID) + "/avatar"
	// No Gravatar: a cookie that passes is answered 404.
	const passed = http.StatusNotFound
	at := func(cookie string) int {
		s, _ := e.cookie("GET", avatar, cookie)
		return s
	}
	now := time.Now().UTC()
	e.svc.MediaCookies.Now = func() time.Time { return now }
	good := e.mediaCookie(e.plain.token, avatar)
	if s := at(good); s != passed {
		t.Fatalf("a good cookie = %d", s)
	}

	name, value, _ := strings.Cut(good, "=")
	raw, err := base64.RawURLEncoding.DecodeString(value)
	must(t, err)
	for what, forged := range map[string]func([]byte){
		"a flipped signature bit": func(b []byte) { b[len(b)-1] ^= 1 },
		"a later expiry":          func(b []byte) { b[len(uid.ID{})+7]++ },
		"another device":          func(b []byte) { copy(b, e.admin.deviceID[:]) },
	} {
		b := slices.Clone(raw)
		forged(b)
		if s := at(name + "=" + base64.RawURLEncoding.EncodeToString(b)); s != http.StatusUnauthorized {
			t.Errorf("%s = %d", what, s)
		}
	}
	for what, v := range map[string]string{"empty": "", "short": value[:20], "not base64": "!" + value[1:], "long": value + "AA"} {
		if s := at(name + "=" + v); s != http.StatusUnauthorized {
			t.Errorf("%s = %d", what, s)
		}
	}
	// Another server's cookie under another port's name.
	if s := at("rabbit-ears-media-1=" + value[:len(value)-2] + "AA"); s != http.StatusUnauthorized {
		t.Errorf("another server's = %d", s)
	}

	if s, _ := e.cookie("GET", "/me", good); s != http.StatusUnauthorized {
		t.Errorf("on an operation that is not an image = %d", s)
	}
	for _, path := range []string{avatar, "/me"} {
		if s, _ := e.do("GET", path, value, nil, nil); s != http.StatusUnauthorized {
			t.Errorf("as a bearer token on %s = %d", path, s)
		}
	}

	issued := now
	now = issued.Add(time.Hour - time.Second)
	if s := at(good); s != passed {
		t.Errorf("within the hour = %d", s)
	}
	now = issued.Add(time.Hour)
	if s := at(good); s != http.StatusUnauthorized {
		t.Errorf("after the hour = %d", s)
	}
	now = issued

	res, body := e.raw("POST", "/auth/sign-out", e.plain.token)
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("sign out = %d %s", res.StatusCode, body)
	}
	var cleared []string
	for _, c := range res.Cookies() {
		if c.MaxAge < 0 && c.HttpOnly {
			cleared = append(cleared, c.Path)
		}
	}
	slices.Sort(cleared)
	if !slices.Equal(cleared, mediaPaths) {
		t.Errorf("sign out cleared %v", cleared)
	}
	if s := at(good); s != http.StatusUnauthorized {
		t.Errorf("signed out = %d", s)
	}

	token, d, err := e.svc.Devices.Register(e.plain.account.ID, e.plain.household.ID, "Tablet", "web")
	must(t, err)
	tablet := e.mediaCookie(token, avatar)
	if s := at(tablet); s != passed {
		t.Fatalf("a second device = %d", s)
	}
	e.expect(204, "DELETE", "/devices/"+itoa(d.ID), e.admin.token, nil, nil)
	if s := at(tablet); s != http.StatusUnauthorized {
		t.Errorf("signed out by an admin = %d", s)
	}

	token, _, err = e.svc.Devices.Register(e.plain.account.ID, e.plain.household.ID, "Phone", "web")
	must(t, err)
	phone := e.mediaCookie(token, avatar)
	a := e.plain.account
	a.RevokedAt = &now
	must(t, e.svc.Accounts.Repo().Update(a, nil))
	if s := at(phone); s != http.StatusUnauthorized {
		t.Errorf("its adult revoked = %d", s)
	}
}

// Only an operation the spec lets take the media cookie takes it; a locked
// device's cookie fares as its header does.
func TestTheMediaCookieIsHonoredOnImagesOnly(t *testing.T) {
	e := newEnv(t)
	doc, err := api.GetSpec()
	must(t, err)
	locked, _, err := e.svc.Devices.Register(e.plain.account.ID, e.plain.household.ID, "Tablet", "web")
	must(t, err)
	lockedCookies := e.mediaCookies(locked)
	e.expect(204, "POST", "/me/lock", locked, nil, nil)
	adminCookies := e.mediaCookies(e.admin.token)
	// Each path gets the cookie set for it, or every cookie where none is,
	// as a browser holding them would send them.
	as := func(cs []*http.Cookie, path string) string {
		var out []string
		for _, c := range cs {
			out = append(out, c.Name+"="+c.Value)
			if strings.HasPrefix(httpapi.BasePath+path, c.Path+"/") {
				return out[len(out)-1]
			}
		}
		return strings.Join(out, "; ")
	}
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
			status, raw := e.cookie(method, concrete, as(adminCookies, concrete))
			if !takesMedia(sec) {
				if status != http.StatusUnauthorized {
					t.Errorf("%s %s with only the media cookie = %d %s", method, path, status, raw)
				}
				continue
			}
			n++
			if status == http.StatusUnauthorized {
				t.Errorf("%s %s refused the media cookie: %s", method, path, raw)
			}
			if op.Extensions["x-while-locked"] != true {
				status, raw := e.cookie(method, concrete, as(lockedCookies, concrete))
				if status != http.StatusForbidden || errorCode(t, raw) != "device_locked" {
					t.Errorf("%s %s while locked = %d %s", method, path, status, raw)
				}
			}
		}
	}
	if n != 5 {
		t.Fatalf("%d operations take the media cookie, want the 5 images", n)
	}
}

// mediaName is the media cookie's name at e's port.
func (e *env) mediaName() string {
	base := strings.TrimSuffix(e.url, httpapi.BasePath)
	return "rabbit-ears-media-" + base[strings.LastIndex(base, ":")+1:]
}

// A cookie counts only under the name and for the path it was set with: not
// under another port's name or none, nor on another path's operation.
func TestTheMediaCookieIsBoundToItsNameAndPath(t *testing.T) {
	e := newEnv(t)
	avatar := "/profiles/" + itoa(e.plain.account.ID) + "/avatar"
	const passed = http.StatusNotFound
	at := func(cookies ...string) int {
		s, _ := e.cookie("GET", avatar, cookies...)
		return s
	}
	good := e.mediaCookie(e.plain.token, avatar)
	if s := at(good); s != passed {
		t.Fatalf("a good cookie = %d", s)
	}
	_, value, _ := strings.Cut(good, "=")
	for _, name := range []string{"rabbit-ears-media-1", "rabbit-ears-media", e.mediaName() + "0", "rabbit-ears-device-x"} {
		if s := at(name + "=" + value); s != http.StatusUnauthorized {
			t.Errorf("under %s = %d", name, s)
		}
	}
	for _, c := range e.mediaCookies(e.plain.token) {
		if c.Path == "/api/v2/profiles" {
			continue
		}
		if c.Value == value {
			t.Errorf("the %s cookie has the profiles cookie's value", c.Path)
		}
		if s := at(e.mediaName() + "=" + c.Value); s != http.StatusUnauthorized {
			t.Errorf("the %s cookie on a profile's avatar = %d", c.Path, s)
		}
	}
}

// Cookies planted beside the real one, under its name and sent first (a
// longer path) or in any number, never stand in for it: junk is passed over,
// and another device's good cookie makes the request answer as no one.
func TestPlantedMediaCookiesNeitherDisplaceNorShadowTheRealOne(t *testing.T) {
	e := newEnv(t)
	avatar := "/profiles/" + itoa(e.plain.account.ID) + "/avatar"
	const passed = http.StatusNotFound
	at := func(cookies ...string) int {
		s, _ := e.cookie("GET", avatar, cookies...)
		return s
	}
	good := e.mediaCookie(e.plain.token, avatar)
	name := e.mediaName()
	_, value, _ := strings.Cut(good, "=")
	var junk []string
	for i := range 6 {
		junk = append(junk, name+"="+value[:len(value)-2]+string(rune('A'+i))+"A", "rabbit-ears-media-"+itoa(uid.N(i))+"=x")
	}
	if s := at(append(junk, good)...); s != passed {
		t.Errorf("after %d junk cookies = %d", len(junk), s)
	}
	if s := at(name+"=junk", good, name+"=more"); s != passed {
		t.Errorf("between junk = %d", s)
	}
	if s := at(good, good); s != passed {
		t.Errorf("twice = %d", s)
	}
	planted := e.mediaCookie(e.admin.token, avatar)
	if s := at(planted, good); s != http.StatusUnauthorized {
		t.Errorf("another device's sent first = %d", s)
	}
	if s := at(good, planted); s != http.StatusUnauthorized {
		t.Errorf("another device's sent after = %d", s)
	}
}

// The cookie is Secure whenever the page asking for it is https, even
// through a proxy the server does not trust that says nothing it believes:
// the browser's Origin or the proxy's X-Forwarded-Proto can only add Secure,
// which costs a liar the cookie. A plain http page on the LAN gets it without.
func TestTheMediaCookieIsSecureOnAnHttpsPage(t *testing.T) {
	e := newEnv(t)
	h, err := httpapi.NewHandler("1.2.3", e.svc)
	must(t, err)
	mint := func(header ...string) []*http.Cookie {
		t.Helper()
		req := httptest.NewRequest("POST", "http://media.example"+httpapi.BasePath+"/auth/media-cookie", nil)
		req.RemoteAddr = "172.17.0.2:40000"
		req.Header.Set("Authorization", "Bearer "+e.plain.token)
		for i := 0; i < len(header); i += 2 {
			req.Header.Set(header[i], header[i+1])
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != http.StatusNoContent {
			t.Fatalf("createMediaCookie = %d %s", w.Code, w.Body)
		}
		return w.Result().Cookies()
	}
	for what, header := range map[string][]string{
		"the page's origin":       {"Origin", "https://media.example"},
		"the proxy's word":        {"X-Forwarded-Proto", "https"},
		"both":                    {"Origin", "https://media.example", "X-Forwarded-Proto", "https"},
		"an https page, any case": {"Origin", "HTTPS://media.example"},
	} {
		for _, c := range mint(header...) {
			if !c.Secure || c.Name != "rabbit-ears-media" {
				t.Errorf("by %s: %s", what, c.String())
			}
		}
	}
	for what, header := range map[string][]string{
		"nothing":          nil,
		"an http page":     {"Origin", "http://192.168.1.5:8080"},
		"an opaque origin": {"Origin", "null"},
		"the proxy's http": {"X-Forwarded-Proto", "http"},
	} {
		for _, c := range mint(header...) {
			if c.Secure {
				t.Errorf("by %s: %s", what, c.String())
			}
		}
	}
}

// The cookie stops working once its device is signed out by a password
// reset, by a password change on another device, or by deleting the account.
func TestTheMediaCookieStopsWithItsDevice(t *testing.T) {
	e := newEnv(t)
	e.withPassword(e.plain)
	avatar := "/profiles/" + itoa(e.plain.account.ID) + "/avatar"
	const passed = http.StatusNotFound
	at := func(cookie string) int {
		s, _ := e.cookie("GET", avatar, cookie)
		return s
	}
	minted := func(token string) string {
		t.Helper()
		c := e.mediaCookie(token, avatar)
		if s := at(c); s != passed {
			t.Fatalf("a good cookie = %d", s)
		}
		return c
	}

	phone, _ := e.secondDevice(e.plain, "Phone", "web")
	c := minted(phone)
	e.expect(204, "PUT", "/me/password", e.plain.token, map[string]any{"currentPassword": password, "newPassword": "second password"}, nil)
	if s := at(c); s != http.StatusUnauthorized {
		t.Errorf("after a password change elsewhere = %d", s)
	}

	o := e.mailing()
	c = minted(e.plain.token)
	e.requestReset(202, e.plain.account.Email)
	var res api.SignInResult
	e.expect(201, "POST", "/auth/password-resets/"+resetToken(t, o, e.plain.account.Email), "", device("password", password), &res)
	if s := at(c); s != http.StatusUnauthorized {
		t.Errorf("after a password reset = %d", s)
	}

	c = minted(res.Token)
	e.deleteSelf(204, res.Token, password)
	if s := at(c); s != http.StatusUnauthorized {
		t.Errorf("after deleting the account = %d", s)
	}
}

// A device switched to a kid keeps its cookie, which then answers as the kid
// does, as the header would: a station the kid may not see is not found.
func TestTheMediaCookieAnswersAsTheKidSwitchedTo(t *testing.T) {
	e := newEnv(t)
	e.stationClock()
	films := e.library("movies")
	pl := e.nightsPlaylist(map[uid.ID]int64{e.film(films, "Lantern", "2001-01-01", "R"): 90})
	var st api.Station
	e.expect(201, "POST", "/stations", e.plain.token, map[string]any{"name": "Nights", "playlistId": pl, "visibility": "household"}, &st)
	e.upload("/stations/"+itoa(st.Id)+"/image", e.plain.token, pngOf(t, 4, 4), &st)
	path := strings.TrimPrefix(*st.ImageUrl, httpapi.BasePath)

	tablet, _ := e.secondDevice(e.plain, "Tablet", "web")
	c := e.mediaCookie(tablet, path)
	if s, raw := e.cookie("GET", path, c); s != http.StatusOK {
		t.Fatalf("as the adult = %d %s", s, raw)
	}
	k := e.kid(e.plain, "Kid")
	e.expect(204, "POST", "/profiles/"+itoa(k.Id)+"/unlock", tablet, map[string]any{}, nil)
	if s, raw := e.cookie("GET", path, c); s != http.StatusNotFound {
		t.Errorf("as the kid = %d %s", s, raw)
	}
	if s, _, _ := e.send("GET", path, tablet, "", nil); s != http.StatusNotFound {
		t.Errorf("as the kid by the header = %d", s)
	}
}

// A lookup that fails answers 500 and tries nothing further: the store, not
// the cookie, failed, and another cookie could name another device.
func TestAFailedMediaCookieLookupFailsClosed(t *testing.T) {
	e := newEnv(t)
	avatar := "/profiles/" + itoa(e.plain.account.ID) + "/avatar"
	good := e.mediaCookie(e.plain.token, avatar)
	must(t, e.db.Close())
	if s, raw := e.cookie("GET", avatar, good, "rabbit-ears-device="+e.admin.token); s != http.StatusInternalServerError {
		t.Errorf("with the store down = %d %s", s, raw)
	}
}
