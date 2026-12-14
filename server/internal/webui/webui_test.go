package webui

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"
)

var built = fstest.MapFS{
	"index.html":            {Data: []byte("app")},
	"assets/app.js":         {Data: []byte("js")},
	"admin/index.html":      {Data: []byte("admin")},
	"admin/assets/admin.js": {Data: []byte("admin js")},
}

func get(t *testing.T, h http.Handler, method, path string) (*http.Response, string) {
	t.Helper()
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(method, path, nil))
	b, _ := io.ReadAll(w.Result().Body)
	return w.Result(), string(b)
}

// The apps' path routes have no file behind them, so every path that is not
// a file loads its app's page: the admin app's under /admin/, the client's
// everywhere else.
func TestServesPagesForPathsAndFilesAsTheyAre(t *testing.T) {
	h := Handler(built)
	for path, want := range map[string]string{
		"/": "app", "/link?code=7KQ4-MNP2": "app", "/join/abc": "app", "/administrator": "app",
		"/movie/abc": "app", "/preferences/household/kid/abc": "app",
		"/assets/app.js": "js",
		"/admin":         "admin", "/admin/": "admin", "/admin/households": "admin", "/admin/occasions/new": "admin",
		"/admin/assets/admin.js": "admin js",
	} {
		res, body := get(t, h, "GET", path)
		if res.StatusCode != 200 || body != want {
			t.Errorf("GET %s = %d %q, want %q", path, res.StatusCode, body, want)
		}
	}
	for _, path := range []string{"/assets/gone.js", "/admin/assets/gone.js"} {
		if res, _ := get(t, h, "GET", path); res.StatusCode != 404 {
			t.Errorf("missing asset %s = %d, want 404", path, res.StatusCode)
		}
	}
	if res, _ := get(t, h, "POST", "/"); res.StatusCode != 405 {
		t.Errorf("POST / = %d, want 405", res.StatusCode)
	}
}

// Pages must be refetched after an upgrade while hashed assets never change,
// and no page may be framed: Link a TV approves with one click.
func TestCachingAndFramingHeaders(t *testing.T) {
	h := Handler(built)
	page, _ := get(t, h, "GET", "/link")
	if page.Header.Get("Cache-Control") != "no-cache" || page.Header.Get("X-Frame-Options") != "DENY" ||
		page.Header.Get("Referrer-Policy") != "no-referrer" || page.Header.Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("page headers %v", page.Header)
	}
	admin, _ := get(t, h, "GET", "/admin/households")
	if admin.Header.Get("Cache-Control") != "no-cache" || admin.Header.Get("X-Frame-Options") != "DENY" {
		t.Errorf("admin page headers %v", admin.Header)
	}
	for _, path := range []string{"/assets/app.js", "/admin/assets/admin.js"} {
		asset, _ := get(t, h, "GET", path)
		if !strings.Contains(asset.Header.Get("Cache-Control"), "immutable") {
			t.Errorf("%s headers %v", path, asset.Header)
		}
	}
}

// Every page, asset and miss carries its app's policy, whole: scripts from
// this server, and in the client the Cast sender SDK's paths only; images and
// media from this server and blob URLs (data: images too), which hls.js and
// the subtitles need. The admin app casts nothing. Any loosening fails here.
func TestPagesCarryAContentSecurityPolicy(t *testing.T) {
	const rest = "; img-src 'self' blob: data:; media-src 'self' blob:; worker-src 'self' blob:; " +
		"style-src 'self' 'unsafe-inline'; frame-ancestors 'none'"
	const client = "default-src 'self'; script-src 'self' https://www.gstatic.com/cv/js/sender/ " +
		"https://www.gstatic.com/cast/sdk/libs/sender/ https://www.gstatic.com/eureka/clank/" + rest
	const admin = "default-src 'self'; script-src 'self'" + rest
	for path, want := range map[string]string{
		"/": client, "/join/abc": client, "/assets/app.js": client, "/assets/missing.js": client, "/administrator": client,
		"/admin": admin, "/admin/": admin, "/admin/households": admin, "/admin/assets/admin.js": admin,
	} {
		res, _ := get(t, Handler(built), "GET", path)
		if got := res.Header.Get("Content-Security-Policy"); got != want {
			t.Errorf("GET %s policy\n got %q\nwant %q", path, got, want)
		}
	}
}

// castLoads are the scripts the Cast sender SDK loads in turn, as Google's
// cast_sender.js names them: the framework, and on Android Chrome its sender
// (the versioned path and the bare one). Desktop Chrome's comes from its
// built-in extension, which page policies do not govern.
var castLoads = []string{
	"https://www.gstatic.com/cast/sdk/libs/sender/1.0/cast_framework.js",
	"https://www.gstatic.com/eureka/clank/120/cast_sender.js",
	"https://www.gstatic.com/eureka/clank/cast_sender.js",
}

// The client's policy admits the SDK URL the client injects and what that
// script loads; the admin's admits none of them, nor the rest of the host.
func TestTheCastSenderLoadsUnderThePolicy(t *testing.T) {
	src, err := os.ReadFile("../../../web/apps/client/src/player/cast/chromecast.ts")
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`const SDK_URL = "([^"]+)"`).FindSubmatch(src)
	if m == nil {
		t.Fatal("chromecast.ts declares no SDK_URL")
	}
	client, _ := get(t, Handler(built), "GET", "/")
	admin, _ := get(t, Handler(built), "GET", "/admin/")
	for _, u := range append([]string{string(m[1])}, castLoads...) {
		if !scriptAllowed(client.Header.Get("Content-Security-Policy"), u) {
			t.Errorf("client policy refuses %s", u)
		}
		if scriptAllowed(admin.Header.Get("Content-Security-Policy"), u) {
			t.Errorf("admin policy admits %s", u)
		}
	}
	for _, u := range []string{"https://www.gstatic.com/other/bundle.js", "https://www.gstatic.com/cast/sdk/libs/caf_receiver/v3/x.js"} {
		if scriptAllowed(client.Header.Get("Content-Security-Policy"), u) {
			t.Errorf("client policy admits %s", u)
		}
	}
}

// scriptAllowed reports whether policy's script-src names u by a source
// that is u itself, its origin, or, ending in /, a prefix of its path, as CSP
// matches a cross-origin URL; the query takes no part.
func scriptAllowed(policy, u string) bool {
	u, _, _ = strings.Cut(u, "?")
	for d := range strings.SplitSeq(policy, ";") {
		f := strings.Fields(d)
		if len(f) == 0 || f[0] != "script-src" {
			continue
		}
		for _, s := range f[1:] {
			origin := strings.Count(s, "/") == 2 && strings.HasPrefix(u, s+"/")
			if s == u || origin || strings.HasSuffix(s, "/") && strings.HasPrefix(u, s) {
				return true
			}
		}
	}
	return false
}

// A binary built without the web client embeds an empty site.
func TestAnEmptySiteAnswersNotFound(t *testing.T) {
	h := Handler(fstest.MapFS{".gitignore": {Data: []byte("*")}})
	for _, path := range []string{"/", "/link", "/admin/", "/.gitignore"} {
		if res, _ := get(t, h, "GET", path); res.StatusCode != 404 {
			t.Errorf("GET %s = %d, want 404", path, res.StatusCode)
		}
	}
}

func TestTheEmbeddedSiteOpens(t *testing.T) {
	if _, err := Site().Open("."); err != nil {
		t.Fatal(err)
	}
}
