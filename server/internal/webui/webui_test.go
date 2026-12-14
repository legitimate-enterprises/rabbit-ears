package webui

import (
	"io"
	"net/http"
	"net/http/httptest"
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

// Every page, asset and miss carries the one policy, whole: scripts from this
// server and the Cast sender SDK's host only, images and media from this
// server and blob URLs (data: images too), which hls.js and the subtitles
// need. Any loosening fails here.
func TestPagesCarryAContentSecurityPolicy(t *testing.T) {
	const want = "default-src 'self'; script-src 'self' https://www.gstatic.com; img-src 'self' blob: data:; " +
		"media-src 'self' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'"
	for _, path := range []string{"/", "/join/abc", "/admin/", "/admin/households", "/assets/app.js", "/assets/missing.js"} {
		res, _ := get(t, Handler(built), "GET", path)
		if got := res.Header.Get("Content-Security-Policy"); got != want {
			t.Errorf("GET %s policy\n got %q\nwant %q", path, got, want)
		}
	}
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
