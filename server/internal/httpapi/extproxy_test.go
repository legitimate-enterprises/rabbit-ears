package httpapi_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/httpapi"
)

// seen is what the extension received.
type seen struct {
	Method, Path, Query, Body string
	Header                    http.Header
}

// proxied registers x as extension "fake" and has it echo each request it
// is sent under /ui/ and /api/ as JSON, with a cookie and a content type of
// its own; seen collects them.
func (e *env) proxied(t *testing.T, x *extensionServer) (secret string, got func() []seen) {
	t.Helper()
	var mu sync.Mutex
	var all []seen
	x.proxied = func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		all = append(all, seen{r.Method, r.URL.Path, r.URL.RawQuery, string(b), r.Header.Clone()})
		mu.Unlock()
		w.Header().Add("Set-Cookie", "leak=1")
		w.Header().Set("Service-Worker-Allowed", "/")
		w.Header().Set("Content-Type", "text/javascript")
		_, _ = io.WriteString(w, "echo "+r.Method+" "+r.URL.Path) //nolint:gosec // a test echo
	}
	p := e.previewExtension(x)
	e.createExtension(201, x, p.Digest, nil)
	reg := <-x.registered
	return reg["proxySecret"], func() []seen { mu.Lock(); defer mu.Unlock(); return append([]seen(nil), all...) }
}

func (e *env) ext(method, path, token string, header map[string]string, body string) (*http.Response, string) {
	e.t.Helper()
	req, err := http.NewRequest(method, e.url+"/ext"+path, strings.NewReader(body))
	must(e.t, err)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range header {
		req.Header.Set(k, v)
	}
	res, err := http.DefaultClient.Do(req)
	must(e.t, err)
	defer func() { _ = res.Body.Close() }()
	b, _ := io.ReadAll(res.Body)
	return res, string(b)
}

func TestUIProxyNeedsNoToken(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	secret, got := e.proxied(t, x)
	res, body := e.ext("GET", "/fake/ui/admin.js?v=2", "", map[string]string{"Cookie": "a=b", "X-Rabbit-Ears-Account-Id": "forged"}, "")
	if res.StatusCode != 200 || body != "echo GET /ui/admin.js" || res.Header.Get("Content-Type") != "text/javascript" ||
		res.Header.Get("X-Content-Type-Options") != "nosniff" || res.Header.Get("Set-Cookie") != "" || res.Header.Get("Service-Worker-Allowed") != "" {
		t.Fatalf("%d %q %v", res.StatusCode, body, res.Header)
	}
	s := got()
	if len(s) != 1 || s[0].Query != "v=2" || s[0].Header.Get("X-Rabbit-Ears-Extension-Secret") != secret ||
		s[0].Header.Get("X-Rabbit-Ears-Account-Id") != "" || s[0].Header.Get("Cookie") != "" {
		t.Fatalf("%+v", s)
	}
	res, _ = e.ext("HEAD", "/fake/ui/admin.js", "", nil, "")
	if res.StatusCode != 200 {
		t.Fatalf("%d", res.StatusCode)
	}
}

func TestUIProxyIsReadOnly(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	_, got := e.proxied(t, x)
	for _, m := range []string{"POST", "PUT", "PATCH", "DELETE"} {
		if res, _ := e.ext(m, "/fake/ui/admin.js", e.admin.token, nil, "x"); res.StatusCode != 405 {
			t.Fatalf("%s: %d", m, res.StatusCode)
		}
	}
	if len(got()) != 0 {
		t.Fatalf("%+v", got())
	}
}

func TestProxyKeepsToItsPrefix(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	_, got := e.proxied(t, x)
	for _, p := range []string{"/fake/ui/..%2fmanifest.json", "/fake/ui/a/..%2f..%2fregister", "/fake/ui/%2e%2e/register", "/fake/ui/a/%2E%2E",
		"/fake/ui/..;/register", "/fake/ui/a/..;x=1%2fregister", "/fake/ui/a%5c..%5cregister"} {
		if res, _ := e.ext("GET", p, "", nil, ""); res.StatusCode != 404 {
			t.Fatalf("%s: %d", p, res.StatusCode)
		}
	}
	if res, _ := e.ext("GET", "/fake/api/..%2fregister", e.admin.token, nil, ""); res.StatusCode != 404 {
		t.Fatalf("api: %d", res.StatusCode)
	}
	if len(got()) != 0 {
		t.Fatalf("%+v", got())
	}
}

func TestAPIProxyRefusesNonAdmins(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	_, got := e.proxied(t, x)
	k := e.key("admin", nil)
	for token, want := range map[string]int{"": 401, "nope": 401, e.plain.token: 403, k.Secret: 403} {
		if res, _ := e.ext("GET", "/fake/api/servers", token, nil, ""); res.StatusCode != want {
			t.Fatalf("%q: %d, want %d", token, res.StatusCode, want)
		}
	}
	if len(got()) != 0 {
		t.Fatalf("the extension saw %+v", got())
	}
}

func TestAPIProxyForwards(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	secret, got := e.proxied(t, x)
	for _, m := range []string{"GET", "POST", "PUT", "PATCH", "DELETE"} {
		res, body := e.ext(m, "/fake/api/servers/3?x=1&y=a%20b", e.admin.token, map[string]string{"Cookie": "a=b", "Content-Type": "application/json"}, `{"a":1}`)
		if res.StatusCode != 200 || body != "echo "+m+" /api/servers/3" || res.Header.Get("Set-Cookie") != "" ||
			res.Header.Get("X-Content-Type-Options") != "nosniff" || res.Header.Get("Service-Worker-Allowed") != "" {
			t.Fatalf("%s: %d %q %v", m, res.StatusCode, body, res.Header)
		}
	}
	s := got()
	if len(s) != 5 {
		t.Fatalf("%+v", s)
	}
	for _, r := range s {
		if r.Query != "x=1&y=a%20b" || r.Body != `{"a":1}` || r.Header.Get("Content-Type") != "application/json" ||
			r.Header.Get("X-Rabbit-Ears-Extension-Secret") != secret || r.Header.Get("X-Rabbit-Ears-Account-Id") != e.admin.account.ID.String() ||
			r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Fatalf("%+v", r)
		}
	}
}

func TestProxyLimitsRequestBodies(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	_, got := e.proxied(t, x)
	if res, _ := e.ext("POST", "/fake/api/big", e.admin.token, nil, strings.Repeat("x", 1<<20+1)); res.StatusCode != 413 {
		t.Fatalf("%d", res.StatusCode)
	}
	if res, _ := e.ext("POST", "/fake/api/ok", e.admin.token, nil, strings.Repeat("x", 1<<20)); res.StatusCode != 200 {
		t.Fatalf("%d", res.StatusCode)
	}
	if s := got(); len(s) != 1 || s[0].Path != "/api/ok" {
		t.Fatalf("%d seen", len(s))
	}
}

func TestProxyDoesNotFollowRedirects(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Errorf("followed to %s", r.URL) }))
	t.Cleanup(other.Close)
	e.proxied(t, x)
	x.proxied = func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, other.URL, http.StatusFound) }
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, _ := http.NewRequest("GET", e.url+"/ext/fake/api/x", nil)
	req.Header.Set("Authorization", "Bearer "+e.admin.token)
	res, err := client.Do(req)
	must(t, err)
	_ = res.Body.Close()
	if res.StatusCode != 302 {
		t.Fatalf("%d", res.StatusCode)
	}
}

func TestUnknownSlugIs404(t *testing.T) {
	e := newEnv(t)
	if res, _ := e.ext("GET", "/nope/ui/admin.js", "", nil, ""); res.StatusCode != 404 {
		t.Fatalf("ui: %d", res.StatusCode)
	}
	if res, _ := e.ext("GET", "/nope/api/x", e.admin.token, nil, ""); res.StatusCode != 404 {
		t.Fatalf("api: %d", res.StatusCode)
	}
}

func TestSilentExtensionIs502(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	e.proxied(t, x)
	x.Close()
	for _, c := range []struct{ path, token string }{{"/fake/ui/admin.js", ""}, {"/fake/api/x", e.admin.token}} {
		res, body := e.ext("GET", c.path, c.token, nil, "")
		var er api.Error
		must(t, json.Unmarshal([]byte(body), &er))
		if res.StatusCode != 502 || er.Code != api.ErrorCodeExtensionUnreachable {
			t.Fatalf("%s: %d %s", c.path, res.StatusCode, body)
		}
	}
}

func TestProxyDropsForgedHeaders(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	secret, got := e.proxied(t, x)
	forged := map[string]string{
		"X-Rabbit-Ears-Account-Id": "forged", "X-Rabbit-Ears-Extension-Secret": "forged",
		"X_Rabbit_Ears_Account_Id": "forged", "X_RABBIT_EARS_EXTENSION_SECRET": "forged",
		"Upgrade": "websocket", "Connection": "Upgrade",
	}
	e.ext("GET", "/fake/api/x", e.admin.token, forged, "")
	e.ext("GET", "/fake/ui/x", "", forged, "")
	s := got()
	if len(s) != 2 {
		t.Fatalf("%+v", s)
	}
	for _, r := range s {
		for k, v := range r.Header {
			n := strings.ToLower(strings.ReplaceAll(k, "_", "-"))
			ours := n == "x-rabbit-ears-extension-secret" && v[0] == secret ||
				n == "x-rabbit-ears-account-id" && v[0] == e.admin.account.ID.String() && r.Path == "/api/x"
			if (strings.HasPrefix(n, "x-rabbit-ears-") && !ours) || n == "upgrade" || strings.Contains(strings.ToLower(strings.Join(v, ",")), "upgrade") {
				t.Fatalf("%s %q reached the extension: %+v", k, v, r.Header)
			}
		}
		if len(r.Header.Values("X-Rabbit-Ears-Extension-Secret")) != 1 {
			t.Fatalf("%+v", r.Header)
		}
	}
}

func TestUIProxySandboxesWhatIsNotAScript(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	e.proxied(t, x)
	for ct, sandboxed := range map[string]bool{
		"text/javascript": false, "application/javascript; charset=utf-8": false, "text/ecmascript": false,
		"text/html": true, "text/html; charset=utf-8": true, "image/svg+xml": true, "application/json": true, "": true,
	} {
		x.proxied = func(w http.ResponseWriter, _ *http.Request) {
			if ct != "" {
				w.Header().Set("Content-Type", ct)
			}
			_, _ = io.WriteString(w, "x")
		}
		res, _ := e.ext("GET", "/fake/ui/x", "", nil, "")
		if got := res.Header.Get("Content-Security-Policy") == "sandbox"; got != sandboxed {
			t.Fatalf("%q: sandboxed %v, want %v", ct, got, sandboxed)
		}
	}
	x.proxied = func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = io.WriteString(w, "x")
	}
	if res, _ := e.ext("GET", "/fake/api/x", e.admin.token, nil, ""); res.Header.Get("Content-Security-Policy") != "" {
		t.Fatalf("api sandboxed: %v", res.Header)
	}
}

func TestProxyRelocatesRedirectsInsideTheExtension(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	e.proxied(t, x)
	var to string
	x.proxied = func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, to, http.StatusFound) }
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	at := func(path, token string) string {
		req, _ := http.NewRequest("GET", e.url+"/ext/fake"+path, nil)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		res, err := client.Do(req)
		must(t, err)
		_ = res.Body.Close()
		return res.Header.Get("Location")
	}
	for _, c := range []struct{ path, token, to, want string }{
		{"/ui/a", "", x.URL + "/ui/b.js?v=1#f", "/api/v2/ext/fake/ui/b.js?v=1#f"},
		{"/api/a", e.admin.token, "/api/servers/3?x=1", "/api/v2/ext/fake/api/servers/3?x=1"},
		{"/api/a", e.admin.token, "/ui/c", "/api/v2/ext/fake/ui/c"},
		{"/api/a", e.admin.token, "b", "/api/v2/ext/fake/api/b"},
		{"/api/a", e.admin.token, "/register", "/register"},
		{"/api/a", e.admin.token, "/uix/a", "/uix/a"},
		{"/api/a", e.admin.token, "https://elsewhere.test/ui/a", "https://elsewhere.test/ui/a"},
		{"/api/a", e.admin.token, "http://127.0.0.1:1/ui/a", "http://127.0.0.1:1/ui/a"},
	} {
		to = c.to
		if got := at(c.path, c.token); got != c.want {
			t.Errorf("%s -> %q: Location %q, want %q", c.path, c.to, got, c.want)
		}
	}
}

func TestHungExtensionIs502(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	e.proxied(t, x)
	httpapi.SetExtensionTimeouts(t, 200*time.Millisecond, 200*time.Millisecond)
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	x.proxied = func(http.ResponseWriter, *http.Request) { <-release }
	for _, c := range []struct{ path, token string }{{"/fake/ui/x", ""}, {"/fake/api/x", e.admin.token}} {
		if res, _ := e.ext("GET", c.path, c.token, nil, ""); res.StatusCode != 502 {
			t.Fatalf("%s: %d", c.path, res.StatusCode)
		}
	}
}
