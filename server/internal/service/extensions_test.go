package service_test

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/rabbitears-media/server/server/internal/account"
	"github.com/rabbitears-media/server/server/internal/apikey"
	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/db/dbtest"
	"github.com/rabbitears-media/server/server/internal/extension"
	"github.com/rabbitears-media/server/server/internal/service"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// fakeExtension serves a manifest and answers its register call with status
// (-1 hangs up without answering), recording each body.
type fakeExtension struct {
	*httptest.Server
	mu       sync.Mutex
	manifest map[string]any
	raw      string // served instead of the manifest when set
	status   int
	bodies   []map[string]string
	// onRegister, when set, runs as the register call arrives.
	onRegister func()
}

func newFakeExtension(t *testing.T) *fakeExtension {
	t.Helper()
	f := &fakeExtension{status: 200, manifest: map[string]any{
		"manifest": 1, "id": "fake", "name": "Fake Extension", "version": "1.0.0", "register": "/register", "webhook": "/webhook",
		"operations": []string{"listLibraries", "getLibrary"}, "events": []string{"library"},
		"admin": map[string]any{"entry": "admin.js", "nav": []map[string]string{{"title": "Servers", "path": "servers"}}},
	}}
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		switch r.URL.Path {
		case "/manifest.json":
			if f.raw != "" {
				_, _ = w.Write([]byte(f.raw))
				return
			}
			_ = json.NewEncoder(w).Encode(f.manifest)
		case "/register":
			var b map[string]string
			_ = json.NewDecoder(r.Body).Decode(&b)
			f.bodies = append(f.bodies, b)
			if f.onRegister != nil {
				f.onRegister()
			}
			switch {
			case f.status < 0:
				c, _, _ := w.(http.Hijacker).Hijack()
				_ = c.Close()
			case f.status >= 300 && f.status < 400:
				http.Redirect(w, r, "/elsewhere", f.status)
			default:
				w.WriteHeader(f.status)
			}
		default:
			t.Errorf("unexpected request %s", r.URL.Path)
		}
	}))
	t.Cleanup(f.Close)
	return f
}

func (f *fakeExtension) set(key string, v any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.manifest[key] = v
}

func (f *fakeExtension) registered() []map[string]string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.bodies)
}

type extFixture struct {
	t     *testing.T
	s     *service.Services
	admin *account.Account
	ext   *fakeExtension
}

func newExtFixture(t *testing.T) *extFixture {
	t.Helper()
	s := service.New(dbtest.Open(t))
	admin, _ := adultWithHousehold(t, s, "admin@example.test")
	admin.IsAdmin = true
	must(t, s.Accounts.Repo().Update(admin, nil))
	s.Extensions.Grantable = func(id string) bool { return id == "listLibraries" || id == "getLibrary" || id == "listItems" }
	s.Extensions.Kinds = []string{"library", "playlist", "household", "station"}
	return &extFixture{t, s, admin, newFakeExtension(t)}
}

// create previews and creates the extension as the admin would.
func (f *extFixture) create() (*extension.Extension, error) {
	f.t.Helper()
	p, err := f.s.Extensions.Preview(f.t.Context(), f.ext.URL)
	must(f.t, err)
	return f.s.Extensions.Create(f.t.Context(), f.admin.ID, f.ext.URL, "http://rabbit.test", "ABCD-1234", p.Digest)
}

func (f *extFixture) counts() (exts, keys, hooks int) {
	f.t.Helper()
	e, err := f.s.Extensions.List()
	must(f.t, err)
	k, err := f.s.APIKeys.Repo().List()
	must(f.t, err)
	h, _, err := f.s.Webhooks.Repo().List(100, 0)
	must(f.t, err)
	return len(e), len(k), len(h)
}

func TestPreviewReportsDigestAndUnknownOperations(t *testing.T) {
	f := newExtFixture(t)
	f.ext.set("operations", []string{"listLibraries", "mintKeys", "nope"})
	p, err := f.s.Extensions.Preview(t.Context(), f.ext.URL+"/")
	if err != nil || p.Manifest.ID != "fake" || len(p.Digest) != 64 || !slices.Equal(p.Unknown, []string{"mintKeys", "nope"}) {
		t.Fatalf("%+v %v", p, err)
	}
	if _, err = f.create(); err == nil || !strings.Contains(err.Error(), "operations[1]") {
		t.Fatalf("an unknown operation was approved: %v", err)
	}
	f.ext.set("name", 7)
	var bad *extension.Invalid
	if _, err = f.s.Extensions.Preview(t.Context(), f.ext.URL); !errors.As(err, &bad) || bad.Field != "name" {
		t.Fatalf("a number for a name: %v", err)
	}
	f.ext.set("name", "Fake Extension")
	f.ext.set("admin", map[string]any{"entry": "admin.js", "nav": []map[string]any{{"title": 5, "path": "a"}}})
	if _, err = f.s.Extensions.Preview(t.Context(), f.ext.URL); !errors.As(err, &bad) || bad.Field != "admin.nav[0].title" {
		t.Fatalf("a number for a nested title: %v", err)
	}
	f.ext.set("admin", map[string]any{"entry": "admin.js", "nav": []map[string]string{{"title": "Servers", "path": "servers"}}})
	f.ext.set("events", []string{"session"})
	if _, err = f.s.Extensions.Preview(t.Context(), f.ext.URL); !errors.As(err, &bad) || bad.Field != "events[0]" {
		t.Fatalf("an event kind that is not allowed: %v", err)
	}
	f.ext.set("events", []string{"library"})
	// A body that is JSON of the wrong shape as a whole names no field.
	f.ext.mu.Lock()
	f.ext.raw = "[1]"
	f.ext.mu.Unlock()
	if _, err = f.s.Extensions.Preview(t.Context(), f.ext.URL); !errors.As(err, &bad) || bad.Field != "body" {
		t.Fatalf("an array for the manifest: %v", err)
	}
	f.ext.mu.Lock()
	f.ext.raw = ""
	f.ext.mu.Unlock()
	f.ext.set("id", "Bad Id")
	if _, err = f.s.Extensions.Preview(t.Context(), f.ext.URL); !errors.As(err, &bad) || bad.Field != "id" {
		t.Fatalf("invalid manifest: %v", err)
	}
	f.ext.Close()
	if _, err = f.s.Extensions.Preview(t.Context(), f.ext.URL); !errors.Is(err, service.ErrExtensionUnreachable) {
		t.Fatalf("no answer: %v", err)
	}
}

func TestCreateRegistersAndSendsCredentials(t *testing.T) {
	f := newExtFixture(t)
	e, err := f.create()
	if err != nil {
		t.Fatal(err)
	}
	got := f.ext.registered()
	if len(got) != 1 {
		t.Fatalf("%d register calls", len(got))
	}
	b := got[0]
	if b["pairingCode"] != "ABCD-1234" || b["extensionId"] != "fake" || b["serverUrl"] != "http://rabbit.test" {
		t.Fatalf("%v", b)
	}
	if !strings.HasPrefix(b["apiKey"], "re_") || !strings.HasPrefix(b["webhookSecret"], "whsec_") || !strings.HasPrefix(b["proxySecret"], "rexp_") ||
		len(b["proxySecret"]) != 48 {
		t.Fatalf("credentials: %v", b)
	}
	k, _, err := f.s.APIKeys.Authenticate(b["apiKey"])
	if err != nil || k.Access != apikey.Scoped || !slices.Equal(k.Operations, []string{"getLibrary", "listLibraries"}) || k.AccountID != f.admin.ID ||
		k.ID != e.APIKeyID || k.Name != "Fake Extension" {
		t.Fatalf("%+v %v", k, err)
	}
	w, err := f.s.Webhooks.Repo().Get(e.WebhookID)
	if err != nil || w.Secret != b["webhookSecret"] || w.URL != f.ext.URL+"/webhook" || !slices.Equal(w.Kinds, []string{"library"}) || !w.Enabled ||
		w.Name != "Fake Extension" {
		t.Fatalf("%+v %v", w, err)
	}
	g, err := f.s.Extensions.BySlug("fake")
	if err != nil || g.ID != e.ID || g.ProxySecret != b["proxySecret"] || g.BaseURL != f.ext.URL || g.ServerURL != "http://rabbit.test" ||
		g.Entry != "admin.js" || g.Name != "Fake Extension" || g.Version != "1.0.0" || !slices.Equal(g.Nav, []extension.Nav{{Title: "Servers", Path: "servers"}}) ||
		g.CreatedBy == nil || *g.CreatedBy != f.admin.ID || g.APIKeyID != e.APIKeyID {
		t.Fatalf("%+v %v", g, err)
	}
}

// The extension's webhook receives nothing until the extension holds its
// secret: it is enabled only once the register call succeeds.
func TestCreateEnablesTheWebhookAfterRegistering(t *testing.T) {
	f := newExtFixture(t)
	during := -1
	f.ext.onRegister = func() {
		hooks, err := f.s.Webhooks.Repo().Enabled()
		must(t, err)
		during = len(hooks)
	}
	e, err := f.create()
	must(t, err)
	if during != 0 {
		t.Fatalf("%d webhooks enabled during registration", during)
	}
	hooks, err := f.s.Webhooks.Repo().Enabled()
	must(t, err)
	if len(hooks) != 1 || hooks[0].ID != e.WebhookID || hooks[0].ModifiedBy == nil || *hooks[0].ModifiedBy != f.admin.ID {
		t.Fatalf("after registration: %+v", hooks)
	}
}

func TestCreateUndoesEverythingWhenRefused(t *testing.T) {
	for name, tc := range map[string]struct {
		status int
		want   error
	}{
		"refused":     {403, service.ErrExtensionRefused},
		"redirected":  {307, service.ErrExtensionRefused},
		"unreachable": {-1, service.ErrExtensionUnreachable},
	} {
		t.Run(name, func(t *testing.T) {
			f := newExtFixture(t)
			f.ext.status = tc.status
			if _, err := f.create(); !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
			if e, k, h := f.counts(); e != 0 || k != 0 || h != 0 {
				t.Fatalf("%d extensions, %d keys, %d webhooks remain", e, k, h)
			}
		})
	}
}

func TestCreateRefusesAChangedManifest(t *testing.T) {
	f := newExtFixture(t)
	p, err := f.s.Extensions.Preview(t.Context(), f.ext.URL)
	must(t, err)
	f.ext.set("version", "2.0.0")
	if _, err = f.s.Extensions.Create(t.Context(), f.admin.ID, f.ext.URL, "http://rabbit.test", "X", p.Digest); !errors.Is(err, service.ErrManifestChanged) {
		t.Fatalf("%v", err)
	}
	if e, k, h := f.counts(); e != 0 || k != 0 || h != 0 || len(f.ext.registered()) != 0 {
		t.Fatalf("%d extensions, %d keys, %d webhooks, %d calls", e, k, h, len(f.ext.registered()))
	}
}

func TestCreateRefusesATakenSlug(t *testing.T) {
	f := newExtFixture(t)
	if _, err := f.create(); err != nil {
		t.Fatal(err)
	}
	if _, err := f.create(); !errors.Is(err, db.ErrConflict) {
		t.Fatalf("%v", err)
	}
	if e, k, h := f.counts(); e != 1 || k != 1 || h != 1 || len(f.ext.registered()) != 1 {
		t.Fatalf("%d extensions, %d keys, %d webhooks, %d calls", e, k, h, len(f.ext.registered()))
	}
}

func TestUpdateReplacesOperationsKindsAndNav(t *testing.T) {
	f := newExtFixture(t)
	e, err := f.create()
	must(t, err)
	f.ext.set("name", "Fake Extension 2")
	f.ext.set("version", "1.1.0")
	f.ext.set("webhook", "/hook2")
	f.ext.set("operations", []string{"listItems"})
	f.ext.set("events", []string{"playlist", "household"})
	f.ext.set("admin", map[string]any{"entry": "v2.js", "nav": []map[string]string{{"title": "A", "path": "a"}, {"title": "B", "path": "b/c"}}})
	p, err := f.s.Extensions.Preview(t.Context(), f.ext.URL)
	must(t, err)
	u, err := f.s.Extensions.Update(t.Context(), e.ID, f.admin.ID, p.Digest)
	if err != nil {
		t.Fatal(err)
	}
	if u.Name != "Fake Extension 2" || u.Version != "1.1.0" || u.Entry != "v2.js" || u.ModifiedBy == nil || *u.ModifiedBy != f.admin.ID ||
		!slices.Equal(u.Nav, []extension.Nav{{Title: "A", Path: "a"}, {Title: "B", Path: "b/c"}}) {
		t.Fatalf("%+v", u)
	}
	k, err := f.s.APIKeys.Repo().Get(e.APIKeyID)
	if err != nil || !slices.Equal(k.Operations, []string{"listItems"}) || k.Name != "Fake Extension 2" || k.ModifiedBy == nil || *k.ModifiedBy != f.admin.ID {
		t.Fatalf("%+v %v", k, err)
	}
	w, err := f.s.Webhooks.Repo().Get(e.WebhookID)
	if err != nil || !slices.Equal(w.Kinds, []string{"household", "playlist"}) || w.URL != f.ext.URL+"/hook2" || w.Name != "Fake Extension 2" || !w.Enabled {
		t.Fatalf("%+v %v", w, err)
	}
	if got := f.ext.registered(); len(got) != 1 {
		t.Fatalf("update registered again: %d calls", len(got))
	}

	f.ext.set("operations", []string{"mintKeys"})
	p, err = f.s.Extensions.Preview(t.Context(), f.ext.URL)
	must(t, err)
	if _, err = f.s.Extensions.Update(t.Context(), e.ID, f.admin.ID, p.Digest); err == nil {
		t.Fatal("an unknown operation was approved")
	}
	f.ext.set("operations", []string{"listItems"})
	if _, err = f.s.Extensions.Update(t.Context(), e.ID, f.admin.ID, p.Digest); !errors.Is(err, service.ErrManifestChanged) {
		t.Fatalf("a stale digest: %v", err)
	}
}

func TestUpdateRefusesANewID(t *testing.T) {
	f := newExtFixture(t)
	e, err := f.create()
	must(t, err)
	f.ext.set("id", "other")
	f.ext.set("version", "9.9.9")
	p, err := f.s.Extensions.Preview(t.Context(), f.ext.URL)
	must(t, err)
	if _, err = f.s.Extensions.Update(t.Context(), e.ID, f.admin.ID, p.Digest); !errors.Is(err, service.ErrExtensionIDChanged) {
		t.Fatalf("%v", err)
	}
	if g, err := f.s.Extensions.Get(e.ID); err != nil || g.Slug != "fake" || g.Version != "1.0.0" {
		t.Fatalf("%+v %v", g, err)
	}
}

func TestDeleteRemovesKeyAndWebhook(t *testing.T) {
	f := newExtFixture(t)
	e, err := f.create()
	must(t, err)
	must(t, f.s.Extensions.Delete(e.ID))
	if x, k, h := f.counts(); x != 0 || k != 0 || h != 0 {
		t.Fatalf("%d extensions, %d keys, %d webhooks remain", x, k, h)
	}
	if err := f.s.Extensions.Delete(e.ID); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("second delete: %v", err)
	}
	if _, err := f.create(); err != nil {
		t.Fatalf("the slug is free again: %v", err)
	}
}

func TestManagedKeyAndWebhookRefuseDirectChanges(t *testing.T) {
	f := newExtFixture(t)
	e, err := f.create()
	must(t, err)
	if _, _, err := f.s.APIKeys.Rotate(e.APIKeyID, nil); !errors.Is(err, service.ErrManaged) {
		t.Fatalf("rotate key: %v", err)
	}
	if err := f.s.APIKeys.Delete(e.APIKeyID); !errors.Is(err, service.ErrManaged) {
		t.Fatalf("delete key: %v", err)
	}
	w, err := f.s.Webhooks.Repo().Get(e.WebhookID)
	must(t, err)
	if err := f.s.Webhooks.Update(w, nil); !errors.Is(err, service.ErrManaged) {
		t.Fatalf("update webhook: %v", err)
	}
	if _, err := f.s.Webhooks.Rotate(e.WebhookID, nil); !errors.Is(err, service.ErrManaged) {
		t.Fatalf("rotate webhook: %v", err)
	}
	if err := f.s.Webhooks.Delete(e.WebhookID); !errors.Is(err, service.ErrManaged) {
		t.Fatalf("delete webhook: %v", err)
	}
	if x, k, h := f.counts(); x != 1 || k != 1 || h != 1 {
		t.Fatalf("%d extensions, %d keys, %d webhooks", x, k, h)
	}
	if m, err := f.s.Extensions.ManagingWebhook(e.WebhookID); err != nil || m.ID != e.ID {
		t.Fatalf("%+v %v", m, err)
	}
	if m, err := f.s.Extensions.ManagingKey(e.APIKeyID); err != nil || m.ID != e.ID {
		t.Fatalf("%+v %v", m, err)
	}
	// Each lookup answers only for its own kind of row.
	if _, err := f.s.Extensions.ManagingKey(e.WebhookID); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("%v", err)
	}
	if _, err := f.s.Extensions.ManagingWebhook(e.APIKeyID); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("%v", err)
	}
	if _, err := f.s.Extensions.ManagingKey(uid.New()); !errors.Is(err, db.ErrNotFound) {
		t.Fatalf("%v", err)
	}

	// Plain rows are untouched by the check.
	plain := &apikey.Key{Name: "Plain", Access: apikey.Read}
	if _, err := f.s.APIKeys.Create(plain, f.admin.ID); err != nil {
		t.Fatal(err)
	}
	if err := f.s.APIKeys.Delete(plain.ID); err != nil {
		t.Fatal(err)
	}
}

func TestAnExtensionKeysAccountCannotBeDeleted(t *testing.T) {
	f := newExtFixture(t)
	e, err := f.create()
	must(t, err)
	other, _ := adultWithHousehold(t, f.s, "b@example.test")
	other.IsAdmin = true
	must(t, f.s.Accounts.Repo().Update(other, nil))

	var blocked *service.ExtensionsActError
	if _, err := f.s.Accounts.Delete(f.admin.ID); !errors.As(err, &blocked) || !slices.Equal(blocked.Names, []string{"Fake Extension"}) ||
		!strings.Contains(err.Error(), "remove extension Fake Extension first") {
		t.Fatalf("delete: %v", err)
	}
	a, err := f.s.Accounts.Repo().Get(f.admin.ID)
	must(t, err)
	if _, err := f.s.Accounts.DeleteOwn(a, nil); !errors.As(err, &blocked) {
		t.Fatalf("delete own: %v", err)
	}
	if _, err := f.s.Households.Delete(*f.admin.HouseholdID, nil); !errors.As(err, &blocked) {
		t.Fatalf("delete household: %v", err)
	}
	plan, err := f.s.Accounts.PlanDeletion(a)
	if err != nil || !slices.Equal(plan.Extensions, []string{"Fake Extension"}) {
		t.Fatalf("plan: %+v %v", plan, err)
	}
	if x, k, h := f.counts(); x != 1 || k != 1 || h != 1 {
		t.Fatalf("%d extensions, %d keys, %d webhooks", x, k, h)
	}
	if _, err := f.s.Accounts.Repo().Get(f.admin.ID); err != nil {
		t.Fatalf("the account went: %v", err)
	}

	// Another account is free to go, and so is this one once the extension is.
	if plan, err = f.s.Accounts.PlanDeletion(other); err != nil || len(plan.Extensions) != 0 {
		t.Fatalf("plan: %+v %v", plan, err)
	}
	must(t, f.s.Extensions.Delete(e.ID))
	if _, err := f.s.Accounts.Delete(f.admin.ID); err != nil {
		t.Fatalf("after removing the extension: %v", err)
	}
}

// An extension's key keeps working: the admin it acts as is not demoted,
// revoked or left without a household of their own while it is registered.
func TestAnExtensionKeysAdminStaysAbleToAct(t *testing.T) {
	f := newExtFixture(t)
	e, err := f.create()
	must(t, err)
	other, _ := adultWithHousehold(t, f.s, "b@example.test")
	other.IsAdmin = true
	must(t, f.s.Accounts.Repo().Update(other, nil))
	key := f.ext.registered()[0]["apiKey"]

	var blocked *service.ExtensionsActError
	get := func() *account.Account {
		a, err := f.s.Accounts.Repo().Get(f.admin.ID)
		must(t, err)
		return a
	}
	demoted := get()
	demoted.IsAdmin = false
	if err := f.s.Accounts.Update(demoted, nil); !errors.As(err, &blocked) || !strings.Contains(err.Error(), "remove extension Fake Extension first") {
		t.Fatalf("demote: %v", err)
	}
	revoked := get()
	now := time.Now()
	revoked.RevokedAt = &now
	if _, err := f.s.Accounts.Revoke(revoked, nil); !errors.As(err, &blocked) {
		t.Fatalf("revoke: %v", err)
	}
	if a := get(); !a.IsAdmin || a.RevokedAt != nil {
		t.Fatalf("changed anyway: %+v", a)
	}
	renamed := get()
	renamed.Name = "Renamed"
	if err := f.s.Accounts.Update(renamed, nil); err != nil {
		t.Fatalf("rename: %v", err)
	}
	if _, _, err := f.s.APIKeys.Authenticate(key); err != nil {
		t.Fatalf("the key stopped working: %v", err)
	}

	// Once the extension is gone, the admin may be demoted.
	must(t, f.s.Extensions.Delete(e.ID))
	must(t, f.s.Accounts.Update(demoted, nil))
}

// An admin an extension acts as keeps a household of their own: leaving it
// is refused, while leaving any other household is not.
func TestAnExtensionKeysAdminKeepsAHome(t *testing.T) {
	f := newExtFixture(t)
	_, home := adultWithHousehold(t, f.s, "owner@example.test")
	_, away := adultWithHousehold(t, f.s, "away@example.test")
	cy := &account.Account{Kind: account.Adult, Email: "cy@example.test", Name: "Cy", IsAdmin: true, PasswordHash: "x", HouseholdID: &home.ID}
	must(t, f.s.Accounts.Repo().Create(cy, nil))
	must(t, f.s.Households.Join(cy, away.ID))
	p, err := f.s.Extensions.Preview(t.Context(), f.ext.URL)
	must(t, err)
	_, err = f.s.Extensions.Create(t.Context(), cy.ID, f.ext.URL, "http://rabbit.test", "ABCD-1234", p.Digest)
	must(t, err)

	var blocked *service.ExtensionsActError
	if _, err := f.s.Households.Leave(cy, home.ID, nil); !errors.As(err, &blocked) {
		t.Fatalf("leave home: %v", err)
	}
	if a, err := f.s.Accounts.Repo().Get(cy.ID); err != nil || a.HouseholdID == nil || *a.HouseholdID != home.ID {
		t.Fatalf("left anyway: %+v %v", a, err)
	}
	if _, err := f.s.Households.Leave(cy, away.ID, nil); err != nil {
		t.Fatalf("leave another: %v", err)
	}
}

// Webhooks and extensions are reached directly, whatever proxy the
// environment names.
func TestDirectTransportIgnoresTheEnvironmentsProxy(t *testing.T) {
	if service.DirectTransport.Proxy != nil {
		t.Fatal("DirectTransport has a proxy")
	}
}
