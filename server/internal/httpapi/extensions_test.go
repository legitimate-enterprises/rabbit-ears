package httpapi_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/live"
)

// extensionServer serves a manifest, records its register call and the
// deliveries to its webhook, and answers the register call with status.
type extensionServer struct {
	*httptest.Server
	mu         sync.Mutex
	manifest   map[string]any
	status     int
	registered chan map[string]string
	delivered  chan delivered
	// proxied answers the requests the proxy forwards: those under /ui/ and
	// /api/.
	proxied http.HandlerFunc
}

func newExtensionServer(t *testing.T) *extensionServer {
	t.Helper()
	x := &extensionServer{status: 200, registered: make(chan map[string]string, 4), delivered: make(chan delivered, 4), manifest: map[string]any{
		"manifest": 1, "id": "fake", "name": "Fake Extension", "version": "1.0.0", "register": "/register", "webhook": "/webhook",
		"operations": []string{"listLibraries", "getLibrary"}, "events": []string{"library"},
		"admin": map[string]any{"entry": "admin.js", "nav": []map[string]string{{"title": "Servers", "path": "servers"}}},
	}}
	x.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		x.mu.Lock()
		defer x.mu.Unlock()
		switch r.URL.Path {
		case "/manifest.json":
			_ = json.NewEncoder(w).Encode(x.manifest)
		case "/register":
			var b map[string]string
			_ = json.NewDecoder(r.Body).Decode(&b)
			x.registered <- b
			w.WriteHeader(x.status)
		case "/webhook":
			b, _ := io.ReadAll(r.Body)
			x.delivered <- delivered{r.Header.Get("X-Rabbit-Ears-Signature"), b}
		default:
			if x.proxied != nil && (strings.HasPrefix(r.URL.Path, "/ui/") || strings.HasPrefix(r.URL.Path, "/api/")) {
				x.proxied(w, r)
				return
			}
			t.Errorf("unexpected request %s", r.URL.Path)
		}
	}))
	t.Cleanup(x.Close)
	return x
}

func (x *extensionServer) set(key string, v any) {
	x.mu.Lock()
	defer x.mu.Unlock()
	x.manifest[key] = v
}

func (x *extensionServer) setStatus(status int) {
	x.mu.Lock()
	defer x.mu.Unlock()
	x.status = status
}

func (e *env) previewExtension(x *extensionServer) api.ExtensionPreview {
	e.t.Helper()
	var p api.ExtensionPreview
	e.expect(200, "POST", "/extensions/preview", e.admin.token, map[string]any{"url": x.URL}, &p)
	return p
}

func (e *env) createExtension(want int, x *extensionServer, digest string, out any) []byte {
	e.t.Helper()
	return e.expect(want, "POST", "/extensions", e.admin.token,
		map[string]any{"url": x.URL, "serverUrl": "http://rabbit.test", "pairingCode": "ABCD-1234", "digest": digest}, out)
}

func TestExtensionLifecycle(t *testing.T) {
	e := newEnv(t)
	e.deliveries(t)
	x := newExtensionServer(t)

	p := e.previewExtension(x)
	if p.Manifest.Id != "fake" || len(p.Digest) != 64 || len(p.UnknownOperations) != 0 || len(p.Operations) != 2 ||
		p.Operations[0].OperationId != "listLibraries" || p.Operations[0].Path != "/libraries" || p.Operations[0].Method != "GET" ||
		p.Operations[1].OperationId != "getLibrary" || p.Manifest.Admin == nil || p.Manifest.Admin.Entry != "admin.js" {
		t.Fatalf("%+v", p)
	}

	var made api.Extension
	raw := e.createExtension(201, x, p.Digest, &made)
	reg := <-x.registered
	if made.Slug != "fake" || made.Name != "Fake Extension" || made.Version != "1.0.0" || made.BaseUrl != x.URL || made.ServerUrl != "http://rabbit.test" ||
		made.Entry == nil || *made.Entry != "admin.js" || len(made.Nav) != 1 || made.Nav[0].Path != "servers" || len(made.Operations) != 2 ||
		made.Operations[0] != "getLibrary" || len(made.Events) != 1 || made.Events[0] != api.EventKind("library") || made.CreatedBy == nil ||
		*made.CreatedBy != e.admin.account.ID {
		t.Fatalf("%s", raw)
	}
	for _, secret := range []string{reg["apiKey"], reg["webhookSecret"], reg["proxySecret"]} {
		if strings.Contains(string(raw), secret) {
			t.Fatalf("a secret is served: %s", raw)
		}
	}
	if reg["pairingCode"] != "ABCD-1234" || reg["extensionId"] != "fake" || reg["serverUrl"] != "http://rabbit.test" {
		t.Fatalf("%v", reg)
	}

	// The key reaches exactly the manifest's operations and the webhook signs
	// with the secret the extension was given.
	e.expect(200, "GET", "/libraries", reg["apiKey"], nil, nil)
	e.expect(403, "GET", "/genres", reg["apiKey"], nil, nil)
	e.svc.Events.Publish(live.Event{Kind: live.Library})
	if d := take(t, x.delivered); !d.signedWith(reg["webhookSecret"]) {
		t.Fatalf("signature %s", d.signature)
	}

	var page api.ExtensionPage
	e.expect(200, "GET", "/extensions", e.admin.token, nil, &page)
	if len(page.Items) != 1 || page.Items[0].Id != made.Id {
		t.Fatalf("%+v", page)
	}
	e.expect(200, "GET", "/extensions/"+itoa(made.Id), e.admin.token, nil, nil)
	var key api.ApiKey
	e.expect(200, "GET", "/api-keys/"+itoa(made.ApiKeyId), e.admin.token, nil, &key)
	var hook api.Webhook
	e.expect(200, "GET", "/webhooks/"+itoa(made.WebhookId), e.admin.token, nil, &hook)
	if key.ManagedBy == nil || *key.ManagedBy != made.Id || hook.ManagedBy == nil || *hook.ManagedBy != made.Id {
		t.Fatalf("not shown as managed: %+v %+v", key, hook)
	}

	x.set("version", "1.1.0")
	x.set("operations", []string{"listLibraries"})
	x.set("events", []string{"station"})
	p = e.previewExtension(x)
	var up api.Extension
	e.expect(200, "PUT", "/extensions/"+itoa(made.Id), e.admin.token, map[string]any{"digest": p.Digest}, &up)
	if up.Version != "1.1.0" || len(up.Operations) != 1 || up.Events[0] != api.EventKind("station") || up.ModifiedBy == nil || up.ApiKeyId != made.ApiKeyId {
		t.Fatalf("%+v", up)
	}
	e.expect(403, "GET", "/libraries/"+itoa(made.Id), reg["apiKey"], nil, nil)
	e.svc.Events.Publish(live.Event{Kind: live.Station})
	if d := take(t, x.delivered); !strings.Contains(string(d.body), `"kind":"station"`) || !d.signedWith(reg["webhookSecret"]) {
		t.Fatalf("%s", d.body)
	}

	e.expect(204, "DELETE", "/extensions/"+itoa(made.Id), e.admin.token, nil, nil)
	e.expect(404, "GET", "/extensions/"+itoa(made.Id), e.admin.token, nil, nil)
	e.expect(404, "GET", "/api-keys/"+itoa(made.ApiKeyId), e.admin.token, nil, nil)
	e.expect(404, "GET", "/webhooks/"+itoa(made.WebhookId), e.admin.token, nil, nil)
	e.expect(401, "GET", "/libraries", reg["apiKey"], nil, nil)
}

// Each failure answers the status and code the spec lists, the error naming
// the manifest field when the manifest is at fault.
func TestExtensionErrors(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	p := e.previewExtension(x)
	var made api.Extension
	e.createExtension(201, x, p.Digest, &made)

	check := func(raw []byte, code string, contains string) {
		t.Helper()
		var er api.Error
		must(t, json.Unmarshal(raw, &er))
		if string(er.Code) != code || !strings.Contains(er.Message, contains) {
			t.Fatalf("%s, want %s naming %q", raw, code, contains)
		}
	}

	// Managed rows answer 409 to their own operations.
	for _, c := range []struct{ method, path string }{
		{"PUT", "/webhooks/" + itoa(made.WebhookId)}, {"POST", "/webhooks/" + itoa(made.WebhookId) + "/rotate"},
		{"DELETE", "/webhooks/" + itoa(made.WebhookId)}, {"POST", "/api-keys/" + itoa(made.ApiKeyId) + "/rotate"},
		{"DELETE", "/api-keys/" + itoa(made.ApiKeyId)},
	} {
		var body any
		if c.method == "PUT" {
			body = map[string]any{"name": "X", "url": "http://x.test", "kinds": []string{}}
		}
		check(e.expect(409, c.method, c.path, e.admin.token, body, nil), "managed", "extension")
	}

	// A taken slug is a conflict; the failed attempt registers nothing.
	check(e.createExtension(409, x, p.Digest, nil), "conflict", "")

	x.set("id", "second")
	p = e.previewExtension(x)
	x.set("version", "9")
	check(e.createExtension(400, x, p.Digest, nil), "manifest_changed", "")
	x.set("version", "1.0.0")

	x.set("operations", []string{"listLibraries", "mintKeys"})
	p = e.previewExtension(x)
	if len(p.UnknownOperations) != 1 || p.UnknownOperations[0] != "mintKeys" || len(p.Operations) != 1 {
		t.Fatalf("%+v", p)
	}
	check(e.createExtension(400, x, p.Digest, nil), "bad_manifest", "operations[1]")
	x.set("operations", []string{"listLibraries"})

	x.set("webhook", "../escape")
	check(e.expect(400, "POST", "/extensions/preview", e.admin.token, map[string]any{"url": x.URL}, nil), "bad_manifest", "webhook")
	x.set("webhook", "/webhook")

	p = e.previewExtension(x)
	x.setStatus(403)
	check(e.createExtension(502, x, p.Digest, nil), "extension_refused", "403")
	x.setStatus(200)
	for range len(x.registered) {
		<-x.registered
	}

	gone := httptest.NewServer(http.NotFoundHandler())
	gone.Close()
	check(e.expect(502, "POST", "/extensions/preview", e.admin.token, map[string]any{"url": gone.URL}, nil), "extension_unreachable", "")
	e.expect(400, "POST", "/extensions/preview", e.admin.token, map[string]any{"url": "ftp://x.test"}, nil)
	field := func(raw []byte, name string) {
		t.Helper()
		if errorCode(t, raw) != "bad_request" || !strings.Contains(string(raw), `"field":"`+name+`"`) {
			t.Fatalf("%s, want bad_request on %s", raw, name)
		}
	}
	for _, u := range []string{x.URL + "?v=1", x.URL + "#f", strings.Replace(x.URL, "://", "://u:p@", 1)} {
		field(e.expect(400, "POST", "/extensions/preview", e.admin.token, map[string]any{"url": u}, nil), "url")
		field(e.expect(400, "POST", "/extensions", e.admin.token,
			map[string]any{"url": u, "serverUrl": "http://rabbit.test", "pairingCode": "ABCD-1234", "digest": p.Digest}, nil), "url")
	}
	field(e.expect(400, "POST", "/extensions", e.admin.token,
		map[string]any{"url": x.URL, "serverUrl": "http://rabbit.test/?x", "pairingCode": "ABCD-1234", "digest": p.Digest}, nil), "serverUrl")

	// Nothing the refused attempts started is left.
	var page api.ExtensionPage
	e.expect(200, "GET", "/extensions", e.admin.token, nil, &page)
	var keys api.ApiKeyPage
	e.expect(200, "GET", "/api-keys", e.admin.token, nil, &keys)
	var hooks api.WebhookPage
	e.expect(200, "GET", "/webhooks", e.admin.token, nil, &hooks)
	if len(page.Items) != 1 || len(keys.Items) != 1 || len(hooks.Items) != 1 {
		t.Fatalf("%d extensions, %d keys, %d webhooks", len(page.Items), len(keys.Items), len(hooks.Items))
	}

	// An update that names another extension changes nothing.
	x.set("id", "other")
	p = e.previewExtension(x)
	check(e.expect(400, "PUT", "/extensions/"+itoa(made.Id), e.admin.token, map[string]any{"digest": p.Digest}, nil), "bad_request", "")
	e.expect(400, "PUT", "/extensions/"+itoa(made.Id), e.admin.token, map[string]any{"digest": "xyz"}, nil)

	for _, c := range []struct{ method, path string }{{"GET", "/extensions"}, {"POST", "/extensions/preview"}, {"GET", "/extensions/" + itoa(made.Id)}} {
		e.expect(403, c.method, c.path, e.plain.token, map[string]any{"url": x.URL}, nil)
	}
}

// A manifest may ask for exactly the kinds of the spec's EventKind enum,
// which are every kind of live's but the admin-only session.
func TestExtensionEventKindsAreTheSpecsEnum(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	doc, err := api.GetSpec()
	must(t, err)
	var enum []string
	for _, v := range doc.Components.Schemas["EventKind"].Value.Enum {
		enum = append(enum, v.(string))
	}
	liveKinds := []string{live.WatchState, live.Playback, live.Station, live.WatchTogether, live.Playlist, live.Library, live.Household, live.Progress, live.Request}
	slices.Sort(enum)
	slices.Sort(liveKinds)
	if !slices.Equal(enum, liveKinds) {
		t.Fatalf("spec enum %v, live kinds %v", enum, liveKinds)
	}
	for _, k := range enum {
		x.set("events", []string{k})
		var p api.ExtensionPreview
		e.expect(200, "POST", "/extensions/preview", e.admin.token, map[string]any{"url": x.URL}, &p)
		if len(p.Manifest.Events) != 1 || string(p.Manifest.Events[0]) != k {
			t.Fatalf("%s: %+v", k, p.Manifest.Events)
		}
	}
	x.set("events", []string{live.Session})
	raw := e.expect(400, "POST", "/extensions/preview", e.admin.token, map[string]any{"url": x.URL}, nil)
	if errorCode(t, raw) != "bad_manifest" || !strings.Contains(string(raw), "events[0]") {
		t.Fatalf("%s", raw)
	}
}

// The account an extension's key acts as stays until the extension goes:
// the deletion previews say so and every way of deleting it answers 409.
func TestAnExtensionKeysAccountCannotBeDeleted(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	p := e.previewExtension(x)
	var made api.Extension
	e.createExtension(201, x, p.Digest, &made)
	second := e.withPassword(e.adult("second@example.test", true))
	e.withPassword(e.admin)

	var d api.AccountDeletion
	e.expect(200, "GET", "/me/deletion", e.admin.token, nil, &d)
	if d.Outcome != api.AccountDeletionOutcomeRefused || d.ExtensionNames == nil || !slices.Equal(*d.ExtensionNames, []string{"Fake Extension"}) {
		t.Fatalf("%+v", d)
	}
	if d = e.deletion(second.token); d.Outcome == api.AccountDeletionOutcomeRefused || d.ExtensionNames != nil {
		t.Fatalf("an account no extension acts as is refused: %+v", d)
	}

	named := func(raw []byte, whose string) {
		t.Helper()
		if errorCode(t, raw) != "conflict" || !strings.Contains(string(raw), "an extension acts as "+whose+"; remove extension Fake Extension first") {
			t.Fatalf("%s", raw)
		}
	}
	named(e.expect(409, "POST", "/me/deletion", e.admin.token, map[string]any{"password": password}, nil), "this account")
	named(e.expect(409, "DELETE", "/accounts/"+itoa(e.admin.account.ID), second.token, nil, nil), "this account")
	named(e.expect(409, "DELETE", "/households/"+itoa(e.admin.household.ID), second.token, nil, nil), "an account in this household")
	e.expect(200, "GET", "/extensions/"+itoa(made.Id), second.token, nil, nil)

	e.expect(204, "DELETE", "/extensions/"+itoa(made.Id), second.token, nil, nil)
	e.expect(204, "DELETE", "/accounts/"+itoa(e.admin.account.ID), second.token, nil, nil)
}

// The owner of a household cannot remove an adult whose key an extension
// acts as either.
func TestOwnerCannotDeleteAnAdultAnExtensionActsAs(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	cy := e.member(e.plain, "Cy", "cy@example.test")
	p := e.previewExtension(x)
	_, err := e.svc.Extensions.Create(t.Context(), cy.account.ID, x.URL, "http://rabbit.test", "ABCD-1234", p.Digest)
	must(t, err)
	raw := e.expect(409, "DELETE", "/profiles/"+itoa(cy.account.ID), e.plain.token, nil, nil)
	if errorCode(t, raw) != "conflict" || !strings.Contains(string(raw), "remove extension Fake Extension first") {
		t.Fatalf("%s", raw)
	}
	e.expect(200, "GET", "/profiles/"+itoa(cy.account.ID), e.plain.token, nil, nil)
}

// The admin an extension's key acts as stays an admin who may sign in while
// it is registered: demoting or revoking them answers 409 naming it, and
// the key keeps working.
func TestAnExtensionKeysAdminCannotBeDemoted(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	p := e.previewExtension(x)
	var made api.Extension
	e.createExtension(201, x, p.Digest, &made)
	key := (<-x.registered)["apiKey"]
	second := e.adult("second@example.test", true)
	self := "/accounts/" + itoa(e.admin.account.ID)
	body := func(admin, revoked bool) map[string]any {
		return map[string]any{"kind": "adult", "name": e.admin.account.Name, "email": e.admin.account.Email, "isAdmin": admin, "revoked": revoked}
	}
	for _, b := range []map[string]any{body(false, false), body(true, true), body(false, true)} {
		raw := e.expect(409, "PUT", self, second.token, b, nil)
		if errorCode(t, raw) != "conflict" || !strings.Contains(string(raw), "remove extension Fake Extension first") {
			t.Fatalf("%v: %s", b, raw)
		}
	}
	var a api.Account
	e.expect(200, "PUT", self, second.token, body(true, false), &a)
	if !a.IsAdmin || a.RevokedAt != nil {
		t.Fatalf("%+v", a)
	}
	e.expect(200, "GET", "/libraries", key, nil, nil)

	e.expect(204, "DELETE", "/extensions/"+itoa(made.Id), second.token, nil, nil)
	e.expect(200, "PUT", self, second.token, body(false, false), nil)
}

// A scoped key granted nothing, as an extension asking for no operation
// gets, lists its operations as empty rather than leaving them out.
func TestAnExtensionKeyWithoutOperationsListsNone(t *testing.T) {
	e := newEnv(t)
	x := newExtensionServer(t)
	x.set("operations", []string{})
	p := e.previewExtension(x)
	var made api.Extension
	e.createExtension(201, x, p.Digest, &made)
	raw := e.expect(200, "GET", "/api-keys/"+itoa(made.ApiKeyId), e.admin.token, nil, nil)
	if !strings.Contains(string(raw), `"operations":[]`) {
		t.Fatalf("%s", raw)
	}
	var keys api.ApiKeyPage
	e.expect(200, "GET", "/api-keys", e.admin.token, nil, &keys)
	if len(keys.Items) != 1 || keys.Items[0].Operations == nil || len(*keys.Items[0].Operations) != 0 {
		t.Fatalf("%+v", keys)
	}
}
