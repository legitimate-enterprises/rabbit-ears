package extension

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

var kinds = []string{"watch_state", "library", "household"}

func valid() *Manifest {
	return &Manifest{
		Manifest: 1, ID: "bridge", Name: "Rabbit Ears Bridge", Version: "1.0.0",
		Description: "Sends approved requests to another program.",
		Register:    "/register", Webhook: "/webhook",
		Operations: []string{"listRequests", "getRequest"},
		Events:     []string{"library"},
		Admin:      &Admin{Entry: "admin.js", Nav: []Nav{{Title: "Servers", Path: "servers"}}},
	}
}

func TestValidate(t *testing.T) {
	long := func(n int) string { return strings.Repeat("é", n) }
	nav := func(n int) []Nav {
		out := make([]Nav, n)
		for i := range out {
			out[i] = Nav{Title: "t", Path: "p"}
		}
		return out
	}
	cases := []struct {
		name  string
		edit  func(*Manifest)
		field string // "" means valid
	}{
		{"valid", func(*Manifest) {}, ""},
		{"minimal", func(m *Manifest) {
			m.Description, m.Operations, m.Events, m.Admin = "", nil, nil, nil
		}, ""},

		{"manifest 2", func(m *Manifest) { m.Manifest = 2 }, "manifest"},
		{"manifest 0", func(m *Manifest) { m.Manifest = 0 }, "manifest"},

		{"id one letter", func(m *Manifest) { m.ID = "a" }, ""},
		{"id 32 chars", func(m *Manifest) { m.ID = "a" + strings.Repeat("0", 31) }, ""},
		{"id with hyphen and digit", func(m *Manifest) { m.ID = "a-1" }, ""},
		{"id empty", func(m *Manifest) { m.ID = "" }, "id"},
		{"id 33 chars", func(m *Manifest) { m.ID = "a" + strings.Repeat("0", 32) }, "id"},
		{"id leading digit", func(m *Manifest) { m.ID = "1a" }, "id"},
		{"id leading hyphen", func(m *Manifest) { m.ID = "-a" }, "id"},
		{"id upper case", func(m *Manifest) { m.ID = "Bridge" }, "id"},
		{"id underscore", func(m *Manifest) { m.ID = "a_b" }, "id"},
		{"id trailing newline", func(m *Manifest) { m.ID = "bridge\n" }, "id"},

		{"name 100", func(m *Manifest) { m.Name = long(100) }, ""},
		{"name empty", func(m *Manifest) { m.Name = "" }, "name"},
		{"name 101", func(m *Manifest) { m.Name = long(101) }, "name"},

		{"version 50", func(m *Manifest) { m.Version = long(50) }, ""},
		{"version empty", func(m *Manifest) { m.Version = "" }, "version"},
		{"version 51", func(m *Manifest) { m.Version = long(51) }, "version"},

		{"description 500", func(m *Manifest) { m.Description = long(500) }, ""},
		{"description 501", func(m *Manifest) { m.Description = long(501) }, "description"},

		{"register root", func(m *Manifest) { m.Register = "/" }, ""},
		{"register empty", func(m *Manifest) { m.Register = "" }, "register"},
		{"register relative", func(m *Manifest) { m.Register = "register" }, "register"},
		{"register dotdot", func(m *Manifest) { m.Register = "/a/../b" }, "register"},
		{"webhook nested", func(m *Manifest) { m.Webhook = "/hooks/in" }, ""},
		{"webhook empty", func(m *Manifest) { m.Webhook = "" }, "webhook"},
		{"webhook relative", func(m *Manifest) { m.Webhook = "webhook" }, "webhook"},
		{"webhook dotdot", func(m *Manifest) { m.Webhook = "/.." }, "webhook"},

		{"operations empty", func(m *Manifest) { m.Operations = []string{} }, ""},
		{"operations duplicate", func(m *Manifest) { m.Operations = []string{"a", "b", "a"} }, "operations[2]"},

		{"events empty", func(m *Manifest) { m.Events = []string{} }, ""},
		{"events several", func(m *Manifest) { m.Events = []string{"library", "household"} }, ""},
		{"events unknown", func(m *Manifest) { m.Events = []string{"library", "nope"} }, "events[1]"},
		{"events duplicate", func(m *Manifest) { m.Events = []string{"library", "library"} }, "events[1]"},

		{"admin entry nested", func(m *Manifest) { m.Admin.Entry = "js/admin.js" }, ""},
		{"admin entry empty", func(m *Manifest) { m.Admin.Entry = "" }, "admin.entry"},
		{"admin entry absolute", func(m *Manifest) { m.Admin.Entry = "/admin.js" }, "admin.entry"},
		{"admin entry dotdot", func(m *Manifest) { m.Admin.Entry = "../admin.js" }, "admin.entry"},
		{"admin entry dotted name", func(m *Manifest) { m.Admin.Entry = "Admin_v1.2-min.js" }, ""},
		{"admin entry dot segment", func(m *Manifest) { m.Admin.Entry = "./admin.js" }, "admin.entry"},
		{"admin entry inner dot segment", func(m *Manifest) { m.Admin.Entry = "js/./admin.js" }, "admin.entry"},
		{"admin entry inner dotdot", func(m *Manifest) { m.Admin.Entry = "js/../admin.js" }, "admin.entry"},
		{"admin entry empty segment", func(m *Manifest) { m.Admin.Entry = "js//admin.js" }, "admin.entry"},
		{"admin entry trailing slash", func(m *Manifest) { m.Admin.Entry = "js/" }, "admin.entry"},
		{"admin entry percent", func(m *Manifest) { m.Admin.Entry = "%2e%2e/admin.js" }, "admin.entry"},
		{"admin entry query", func(m *Manifest) { m.Admin.Entry = "admin.js?v=1" }, "admin.entry"},
		{"admin entry fragment", func(m *Manifest) { m.Admin.Entry = "admin.js#x" }, "admin.entry"},
		{"admin entry backslash", func(m *Manifest) { m.Admin.Entry = `js\admin.js` }, "admin.entry"},
		{"admin entry scheme", func(m *Manifest) { m.Admin.Entry = "https:admin.js" }, "admin.entry"},
		{"admin entry space", func(m *Manifest) { m.Admin.Entry = "ad min.js" }, "admin.entry"},

		{"nav 1", func(m *Manifest) { m.Admin.Nav = nav(1) }, ""},
		{"nav 10", func(m *Manifest) { m.Admin.Nav = nav(10) }, ""},
		{"nav none", func(m *Manifest) { m.Admin.Nav = nil }, "admin.nav"},
		{"nav 11", func(m *Manifest) { m.Admin.Nav = nav(11) }, "admin.nav"},
		{"nav title 40", func(m *Manifest) { m.Admin.Nav[0].Title = long(40) }, ""},
		{"nav title empty", func(m *Manifest) { m.Admin.Nav[0].Title = "" }, "admin.nav[0].title"},
		{"nav title 41", func(m *Manifest) { m.Admin.Nav[0].Title = long(41) }, "admin.nav[0].title"},
		{"nav path nested", func(m *Manifest) { m.Admin.Nav[0].Path = "a-1/b/c-2" }, ""},
		{"nav path empty", func(m *Manifest) { m.Admin.Nav[0].Path = "" }, "admin.nav[0].path"},
		{"nav path upper", func(m *Manifest) { m.Admin.Nav[0].Path = "Servers" }, "admin.nav[0].path"},
		{"nav path leading slash", func(m *Manifest) { m.Admin.Nav[0].Path = "/servers" }, "admin.nav[0].path"},
		{"nav path trailing slash", func(m *Manifest) { m.Admin.Nav[0].Path = "servers/" }, "admin.nav[0].path"},
		{"nav path empty segment", func(m *Manifest) { m.Admin.Nav[0].Path = "a//b" }, "admin.nav[0].path"},
		{"nav path dotdot", func(m *Manifest) { m.Admin.Nav[0].Path = "a/../b" }, "admin.nav[0].path"},
		{"nav second entry", func(m *Manifest) {
			m.Admin.Nav = append(m.Admin.Nav, Nav{Title: "x", Path: "bad path"})
		}, "admin.nav[1].path"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			m := valid()
			c.edit(m)
			err := m.Validate(kinds)
			if c.field == "" {
				if err != nil {
					t.Fatalf("want valid, got %v", err)
				}
				return
			}
			var inv *Invalid
			if !errors.As(err, &inv) {
				t.Fatalf("want *Invalid, got %v", err)
			}
			if inv.Field != c.field {
				t.Errorf("field: got %q, want %q", inv.Field, c.field)
			}
			if !strings.Contains(inv.Error(), c.field) {
				t.Errorf("error %q does not name %q", inv.Error(), c.field)
			}
		})
	}
}

const body = `{"manifest":1,"id":"bridge","name":"Bridge","version":"1.0.0",
"register":"/register","webhook":"/webhook","operations":["listRequests"],
"events":["library"],"admin":{"entry":"admin.js","nav":[{"title":"T","path":"p"}]},
"future":{"x":1}}`

func serve(t *testing.T, h http.HandlerFunc) string {
	t.Helper()
	s := httptest.NewServer(h)
	t.Cleanup(s.Close)
	return s.URL
}

func TestFetch(t *testing.T) {
	var path string
	url := serve(t, func(w http.ResponseWriter, r *http.Request) {
		path = r.URL.Path
		_, _ = w.Write([]byte(body))
	})
	// A trailing slash on the base URL must not double up.
	m, digest, err := Fetch(context.Background(), http.DefaultClient, url+"/")
	if err != nil {
		t.Fatal(err)
	}
	if path != "/manifest.json" {
		t.Errorf("path: got %q", path)
	}
	sum := sha256.Sum256([]byte(body))
	if digest != hex.EncodeToString(sum[:]) {
		t.Errorf("digest: got %q", digest)
	}
	want := &Manifest{
		Manifest: 1, ID: "bridge", Name: "Bridge", Version: "1.0.0",
		Register: "/register", Webhook: "/webhook",
		Operations: []string{"listRequests"}, Events: []string{"library"},
		Admin: &Admin{Entry: "admin.js", Nav: []Nav{{Title: "T", Path: "p"}}},
	}
	if m.ID != want.ID || m.Manifest != 1 || m.Admin == nil || m.Admin.Nav[0] != want.Admin.Nav[0] ||
		m.Admin.Entry != "admin.js" || m.Register != "/register" || m.Webhook != "/webhook" ||
		len(m.Operations) != 1 || m.Operations[0] != "listRequests" || m.Events[0] != "library" {
		t.Errorf("got %+v", m)
	}
	if err := m.Validate(kinds); err != nil {
		t.Errorf("unknown fields must be ignored: %v", err)
	}
}

func TestFetchDigestTracksBody(t *testing.T) {
	cur := body
	url := serve(t, func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(cur)) })
	_, d1, err := Fetch(context.Background(), http.DefaultClient, url)
	if err != nil {
		t.Fatal(err)
	}
	_, same, _ := Fetch(context.Background(), http.DefaultClient, url)
	cur = strings.Replace(body, `"1.0.0"`, `"1.0.1"`, 1)
	_, d2, err := Fetch(context.Background(), http.DefaultClient, url)
	if err != nil {
		t.Fatal(err)
	}
	if d1 != same || d1 == d2 {
		t.Errorf("digests: %s %s %s", d1, same, d2)
	}
}

func TestFetchErrors(t *testing.T) {
	cases := map[string]http.HandlerFunc{
		"not found":  func(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) },
		"server err": func(w http.ResponseWriter, r *http.Request) { http.Error(w, body, 500) },
		"not json":   func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte("<html>")) },
		"wrong type": func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(`{"manifest":"1"}`)) },
		"too large": func(w http.ResponseWriter, r *http.Request) {
			pad := strings.Repeat(" ", maxBody)
			_, _ = w.Write([]byte(body + pad))
		},
	}
	for name, h := range cases {
		t.Run(name, func(t *testing.T) {
			if _, _, err := Fetch(context.Background(), http.DefaultClient, serve(t, h)); err == nil {
				t.Fatal("want error")
			}
		})
	}
	t.Run("unreachable", func(t *testing.T) {
		s := httptest.NewServer(nil)
		url := s.URL
		s.Close()
		if _, _, err := Fetch(context.Background(), http.DefaultClient, url); err == nil {
			t.Fatal("want error")
		}
	})
}

func TestFetchBodyAtLimit(t *testing.T) {
	url := serve(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(body + strings.Repeat(" ", maxBody-len(body))))
	})
	if _, _, err := Fetch(context.Background(), http.DefaultClient, url); err != nil {
		t.Fatalf("a body of exactly the limit is allowed: %v", err)
	}
}
