package httpapi_test

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"rsc.io/qr"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/httpapi"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/transcode"
)

const publicURL = "https://media.example.com"

func TestPublicURLIsReportedOnlyWhenSet(t *testing.T) {
	e := newEnv(t)
	e.svc.Playback.Engine = transcode.New(transcode.Config{Root: t.TempDir()})
	var h api.Health
	var s api.Settings
	read := func() []byte {
		raw := e.expect(200, "GET", "/health", "", nil, &h)
		return append(raw, e.expect(200, "GET", "/settings", e.admin.token, nil, &s)...)
	}
	if raw := read(); h.PublicUrl != nil || s.PublicUrl != nil || bytes.Contains(raw, []byte("publicUrl")) {
		t.Fatalf("unset, yet reported: %s", raw)
	}
	e.svc.PublicURL = publicURL
	read()
	if h.PublicUrl == nil || *h.PublicUrl != publicURL || s.PublicUrl == nil || *s.PublicUrl != publicURL {
		t.Fatalf("health %+v settings %+v", h, s)
	}
}

// The QR holds the public address whatever address the device asked at, and
// that address only while there is no public one.
func TestDeviceLinkQRHoldsThePublicURL(t *testing.T) {
	e := newEnv(t)
	c := e.newLink()
	holds := func(want string) {
		t.Helper()
		_, got := e.raw("GET", "/device-links/"+itoa(c.Id)+"/qr?token="+c.PollToken, "")
		code, err := qr.Encode(want, qr.M)
		must(t, err)
		if !bytes.Equal(got, code.PNG()) {
			t.Fatalf("the QR does not hold %s", want)
		}
	}
	holds(strings.TrimSuffix(e.url, httpapi.BasePath) + c.Link)
	e.svc.PublicURL = publicURL
	holds(publicURL + c.Link)
}

// A request naming the public address's host has its scheme, though no proxy
// on this host vouched for it; one naming any other host is judged as it is
// without a public address.
func TestOriginTakesThePublicURLsSchemeOnItsHost(t *testing.T) {
	e := newEnv(t)
	e.svc.PublicURL = publicURL
	p := newIDP(t)
	prov := e.provider(p, nil)
	start := httpapi.BasePath + "/auth/sso/" + itoa(prov.Id) + "/start"
	h, err := httpapi.NewHandler("1.2.3", e.svc)
	must(t, err)
	const callback = httpapi.BasePath + "/auth/sso/callback"
	for host, want := range map[string]string{
		"media.example.com":      publicURL,
		"MEDIA.example.com":      publicURL,
		"media.example.com:8477": "http://media.example.com:8477",
		"192.168.1.31:8477":      "http://192.168.1.31:8477",
	} {
		req := httptest.NewRequest("GET", "http://"+host+start, nil)
		req.RemoteAddr = "192.0.2.10:51000"
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != http.StatusFound {
			t.Fatalf("%s: %d %s", host, w.Code, w.Body)
		}
		to, err := url.Parse(w.Header().Get("Location"))
		must(t, err)
		uri, cookie := to.Query().Get("redirect_uri"), w.Header().Get("Set-Cookie")
		if uri != want+callback || strings.Contains(cookie, "Secure") != (want == publicURL) {
			t.Errorf("%s: %s %s", host, uri, cookie)
		}
	}
}
