package httpapi_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/apikey"
	"github.com/rabbitears-media/server/server/internal/service"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// key has the env's admin make an API key of access, expiring at exp when
// given.
func (e *env) key(access string, exp *time.Time) api.ApiKeySecret {
	e.t.Helper()
	return e.keyOf(access, exp, nil)
}

// keyOf is key with the operations a scoped key may call.
func (e *env) keyOf(access string, exp *time.Time, ops []string) api.ApiKeySecret {
	e.t.Helper()
	in := map[string]any{"name": access + " key", "access": access}
	if ops != nil {
		in["operations"] = ops
	}
	if exp != nil {
		in["expiresAt"] = exp
	}
	var out api.ApiKeySecret
	e.expect(201, "POST", "/api-keys", e.admin.token, in, &out)
	return out
}

// Every operation the spec secures answers each key access exactly as the
// spec says: read reaches the GET operations without the admin scope, write
// every operation without it, admin every one; an operation marked
// x-no-api-key refuses them all; scoped reaches exactly the operations it
// lists. Allowed means neither 401 nor 403.
func TestAPIKeyAccessFollowsTheSpec(t *testing.T) {
	e := newEnv(t)
	doc, err := api.GetSpec()
	must(t, err)
	granted := []string{"listLibraryFolders", "createPlaylist", "listLibraries"} // an admin GET, a POST and a GET
	keys := map[string]string{"read": e.key("read", nil).Secret, "write": e.key("write", nil).Secret, "admin": e.key("admin", nil).Secret,
		"scoped": e.keyOf("scoped", nil, granted).Secret}
	reached := 0
	blocked := 0
	for path, item := range doc.Paths.Map() {
		concrete := pathParam.ReplaceAllStringFunc(path, func(p string) string {
			if p == "{code}" {
				return "AAAA-AAAA"
			}
			return uid.N(999).String()
		})
		for method, op := range item.Operations() {
			sec := doc.Security
			if op.Security != nil {
				sec = *op.Security
			}
			if len(sec) == 0 {
				if op.Extensions["x-no-api-key"] != nil {
					t.Errorf("%s %s: x-no-api-key on an operation that takes no token", method, path)
				}
				continue
			}
			admin := len(sec[0]["device"]) > 0
			none := op.Extensions["x-no-api-key"] == true
			if none {
				blocked++
			}
			for access, secret := range keys {
				read := method == http.MethodGet || method == http.MethodHead
				denied := none || admin && access != "admin" || access == "read" && !read
				if access == "scoped" {
					denied = none || !slices.Contains(granted, op.OperationID)
					if !denied {
						reached++
					}
				}
				status, raw := e.do(method, concrete, secret, nil, nil)
				switch {
				case denied && (status != http.StatusForbidden || errorCode(t, raw) != "forbidden"):
					t.Errorf("%s %s with a %s key = %d %s, want 403", method, path, access, status, raw)
				case status >= 500:
					t.Errorf("%s %s with a %s key = %d %s", method, path, access, status, raw)
				// requests_off is the operation's own answer, past the key's check.
				case !denied && (status == http.StatusUnauthorized || status == http.StatusForbidden) && errorCode(t, raw) != "requests_off":
					t.Errorf("%s %s with a %s key = %d %s, want it allowed", method, path, access, status, raw)
				}
			}
		}
	}
	if blocked == 0 {
		t.Fatal("no operation is marked x-no-api-key")
	}
	if reached != len(granted) {
		t.Fatalf("scoped key reached %d operations, want %d", reached, len(granted))
	}
}

// A stored list is no grant of an operation no key may call.
func TestScopedKeyCannotCallAKeyManagementOperationItStores(t *testing.T) {
	e := newEnv(t)
	k := e.keyOf("scoped", nil, []string{"listLibraries"})
	must(t, apikey.New(e.db).SetOperations(k.ApiKey.Id, []string{"createApiKey", "listLibraries"}, nil))
	e.expect(403, "POST", "/api-keys", k.Secret, map[string]any{"name": "Mint", "access": "admin"}, nil)
	e.expect(200, "GET", "/libraries", k.Secret, nil, nil)
}

func TestScopedKeyInputIsChecked(t *testing.T) {
	e := newEnv(t)
	post := func(want int, in map[string]any) []byte {
		e.t.Helper()
		return e.expect(want, "POST", "/api-keys", e.admin.token, in, nil)
	}
	post(400, map[string]any{"name": "No list", "access": "scoped"})
	post(400, map[string]any{"name": "Empty", "access": "scoped", "operations": []string{}})
	post(400, map[string]any{"name": "Read", "access": "read", "operations": []string{"listItems"}})
	post(400, map[string]any{"name": "Unknown", "access": "scoped", "operations": []string{"listItems", "noSuchOperation"}})
	post(400, map[string]any{"name": "Mint", "access": "scoped", "operations": []string{"createApiKey"}})
	post(400, map[string]any{"name": "Open", "access": "scoped", "operations": []string{"getHealth"}})
	var out api.ApiKeySecret
	e.expect(201, "POST", "/api-keys", e.admin.token, map[string]any{"name": "Fine", "access": "scoped",
		"operations": []string{"listItems", "getItem", "listItems"}}, &out)
	if out.ApiKey.Operations == nil || !slices.Equal(*out.ApiKey.Operations, []string{"getItem", "listItems"}) {
		t.Fatalf("%+v", out.ApiKey.Operations)
	}
	var got api.ApiKey
	e.expect(200, "GET", "/api-keys/"+itoa(out.ApiKey.Id), e.admin.token, nil, &got)
	if got.Operations == nil || len(*got.Operations) != 2 {
		t.Fatalf("%+v", got.Operations)
	}
	var read api.ApiKeySecret
	e.expect(201, "POST", "/api-keys", e.admin.token, map[string]any{"name": "Plain", "access": "read"}, &read)
	if read.ApiKey.Operations != nil {
		t.Fatalf("an unscoped key lists operations: %v", *read.ApiKey.Operations)
	}
}

func TestAPIKeyLifecycle(t *testing.T) {
	e := newEnv(t)
	id := uid.New()
	exp := time.Now().Add(30 * 24 * time.Hour).UTC().Truncate(time.Millisecond)
	var made api.ApiKeySecret
	raw := e.expect(201, "POST", "/api-keys", e.admin.token, map[string]any{"id": id, "name": "Home Assistant", "access": "read", "expiresAt": exp}, &made)
	k := made.ApiKey
	if k.Id != id || k.Name != "Home Assistant" || k.Access != api.ReadKey || k.AccountId != e.admin.account.ID ||
		k.AccountName != e.admin.account.Name || k.ExpiresAt == nil || !k.ExpiresAt.Equal(exp) || k.LastUsedAt != nil ||
		k.CreatedBy == nil || *k.CreatedBy != e.admin.account.ID {
		t.Fatalf("%s", raw)
	}
	if !strings.HasPrefix(made.Secret, "re_") || len(made.Secret) != 46 {
		t.Fatalf("secret %q", made.Secret)
	}
	e.expect(409, "POST", "/api-keys", e.admin.token, map[string]any{"id": id, "name": "Again", "access": "read"}, nil)
	e.expect(400, "POST", "/api-keys", e.admin.token, map[string]any{"name": "Past", "access": "read", "expiresAt": time.Now().Add(-time.Minute)}, nil)
	e.expect(400, "POST", "/api-keys", e.admin.token, map[string]any{"name": "Owner", "access": "owner"}, nil)
	e.expect(403, "POST", "/api-keys", e.plain.token, map[string]any{"name": "Mine", "access": "read"}, nil)

	// Only the secret's hash is stored, and no response but the one-time
	// one carries either.
	var stored string
	must(t, e.db.QueryRow(`SELECT token_hash FROM api_key WHERE id = ?`, id).Scan(&stored))
	if stored != service.HashToken(made.Secret) {
		t.Fatalf("stored %q", stored)
	}
	var page api.ApiKeyPage
	list := e.expect(200, "GET", "/api-keys", e.admin.token, nil, &page)
	one := e.expect(200, "GET", "/api-keys/"+itoa(id), e.admin.token, nil, nil)
	for _, b := range [][]byte{list, one} {
		if bytes.Contains(b, []byte(made.Secret)) || bytes.Contains(b, []byte(stored)) || bytes.Contains(b, []byte("secret")) {
			t.Fatalf("secret or hash served: %s", b)
		}
	}
	if len(page.Items) != 1 || page.Items[0].Id != id {
		t.Fatalf("%+v", page)
	}

	// The key acts as its admin: their household and their view.
	var libs api.LibraryPage
	e.expect(200, "GET", "/libraries", made.Secret, nil, &libs)
	e.expect(200, "GET", "/profiles", made.Secret, nil, nil)
	var pl api.Playlist
	e.expect(201, "POST", "/profiles/"+itoa(e.admin.account.ID)+"/playlists", e.key("write", nil).Secret,
		map[string]any{"name": "Scripted", "kind": "movies"}, &pl)
	if pl.CreatedBy == nil || *pl.CreatedBy != e.admin.account.ID {
		t.Fatalf("a key's write is not its admin's: %+v", pl)
	}
	e.expect(404, "GET", "/profiles/"+itoa(e.plain.account.ID)+"/playlists", made.Secret, nil, nil)
	var got api.ApiKey
	e.expect(200, "GET", "/api-keys/"+itoa(id), e.admin.token, nil, &got)
	if got.LastUsedAt == nil {
		t.Fatal("use not recorded")
	}

	// Rotating replaces the secret at once and keeps the rest.
	var rotated api.ApiKeySecret
	e.expect(200, "POST", "/api-keys/"+itoa(id)+"/rotate", e.admin.token, nil, &rotated)
	if rotated.Secret == made.Secret || !strings.HasPrefix(rotated.Secret, "re_") || rotated.ApiKey.Name != "Home Assistant" ||
		rotated.ApiKey.Access != api.ReadKey || !rotated.ApiKey.ExpiresAt.Equal(exp) {
		t.Fatalf("%+v", rotated)
	}
	e.expect(401, "GET", "/libraries", made.Secret, nil, nil)
	e.expect(200, "GET", "/libraries", rotated.Secret, nil, nil)
	e.expect(404, "POST", "/api-keys/"+itoa(uid.N(999))+"/rotate", e.admin.token, nil, nil)

	// Another admin manages every key.
	other := e.adult("other@example.test", true)
	e.expect(204, "DELETE", "/api-keys/"+itoa(id), other.token, nil, nil)
	e.expect(401, "GET", "/libraries", rotated.Secret, nil, nil)
	e.expect(404, "GET", "/api-keys/"+itoa(id), e.admin.token, nil, nil)
	e.expect(404, "DELETE", "/api-keys/"+itoa(id), e.admin.token, nil, nil)
}

// An expired key answers 401, stays listed, cannot be rotated, and can be
// deleted.
func TestExpiredAPIKey(t *testing.T) {
	e := newEnv(t)
	soon := time.Now().Add(time.Hour)
	k := e.key("write", &soon)
	e.expect(200, "GET", "/libraries", k.Secret, nil, nil)
	_, err := e.db.Exec(`UPDATE api_key SET expires_at = ?`, time.Now().Add(-time.Second).UnixMilli())
	must(t, err)
	e.expect(401, "GET", "/libraries", k.Secret, nil, nil)
	var page api.ApiKeyPage
	e.expect(200, "GET", "/api-keys", e.admin.token, nil, &page)
	if len(page.Items) != 1 {
		t.Fatalf("%+v", page)
	}
	if errorCode(t, e.expect(409, "POST", "/api-keys/"+itoa(k.ApiKey.Id)+"/rotate", e.admin.token, nil, nil)) != "conflict" {
		t.Fatal("expired rotate is not a conflict")
	}
	e.expect(204, "DELETE", "/api-keys/"+itoa(k.ApiKey.Id), e.admin.token, nil, nil)
}

// A key works only while its admin may sign in and is still an admin, and
// goes with their account; their password changing leaves it alone.
func TestAPIKeyFollowsItsAdmin(t *testing.T) {
	e := newEnv(t)
	e.withPassword(e.admin)
	k := e.key("admin", nil)
	e.expect(204, "PUT", "/me/password", e.admin.token, map[string]any{"currentPassword": password, "newPassword": "a brand new pw"}, nil) //nolint:gosec // test password
	e.expect(200, "GET", "/libraries", k.Secret, nil, nil)
	e.expect(204, "PUT", "/accounts/"+itoa(e.admin.account.ID)+"/password", e.admin.token, map[string]any{"password": "another new pw"}, nil)
	e.expect(200, "GET", "/libraries", k.Secret, nil, nil)

	a, err := e.svc.Accounts.Repo().Get(e.admin.account.ID)
	must(t, err)
	a.IsAdmin = false
	must(t, e.svc.Accounts.Repo().Update(a, nil))
	e.expect(401, "GET", "/libraries", k.Secret, nil, nil)
	a.IsAdmin = true
	now := time.Now()
	a.RevokedAt = &now
	must(t, e.svc.Accounts.Repo().Update(a, nil))
	e.expect(401, "GET", "/libraries", k.Secret, nil, nil)

	other := e.adult("other@example.test", true)
	e.expect(204, "DELETE", "/accounts/"+itoa(e.admin.account.ID), other.token, nil, nil)
	if n := e.count(`SELECT COUNT(*) FROM api_key`); n != 0 {
		t.Fatalf("%d keys outlived their account", n)
	}
}

// Last used is written at most once a minute.
func TestAPIKeyLastUsedIsThrottled(t *testing.T) {
	e := newEnv(t)
	k := e.key("read", nil)
	e.expect(200, "GET", "/libraries", k.Secret, nil, nil)
	var first int64
	must(t, e.db.QueryRow(`SELECT last_used_at FROM api_key`).Scan(&first))
	e.expect(200, "GET", "/libraries", k.Secret, nil, nil)
	if n := e.count(`SELECT COUNT(*) FROM api_key WHERE last_used_at = ?`, first); n != 1 {
		t.Fatal("last used rewritten within a minute")
	}
	_, err := e.db.Exec(`UPDATE api_key SET last_used_at = ?`, time.Now().Add(-61*time.Second).UnixMilli())
	must(t, err)
	e.expect(200, "GET", "/libraries", k.Secret, nil, nil)
	var again int64
	must(t, e.db.QueryRow(`SELECT last_used_at FROM api_key`).Scan(&again))
	if time.Since(time.UnixMilli(again)) > 10*time.Second {
		t.Fatal("last used not written after a minute")
	}
}

// Wrong keys from one source count as failed sign-ins: past the limit they
// answer 429 and sign-in from there is paused too. Device tokens and keys
// that work are not limited.
func TestWrongAPIKeysAreLimited(t *testing.T) {
	e := newEnv(t)
	k := e.key("read", nil)
	call := func(token, from string) int {
		req, err := http.NewRequest("GET", e.url+"/libraries", nil)
		must(t, err)
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Forwarded-For", from)
		res, err := http.DefaultClient.Do(req)
		must(t, err)
		_ = res.Body.Close()
		return res.StatusCode
	}
	for range 3 {
		if got := call("bogus", "203.0.113.7"); got != 401 {
			t.Fatalf("bad device token = %d", got)
		}
	}
	for i := range 10 {
		if got := call("re_wrong", "203.0.113.7"); got != 401 {
			t.Fatalf("wrong key %d = %d", i, got)
		}
	}
	if got := call("re_wrong", "203.0.113.7"); got != 429 {
		t.Fatalf("wrong key past the limit = %d", got)
	}
	body, err := json.Marshal(device("email", e.admin.account.Email, "password", "x"))
	must(t, err)
	req, err := http.NewRequest("POST", e.url+"/auth/sign-in", bytes.NewReader(body))
	must(t, err)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Forwarded-For", "203.0.113.7")
	res, err := http.DefaultClient.Do(req)
	must(t, err)
	_ = res.Body.Close()
	if res.StatusCode != 429 {
		t.Fatalf("sign-in from the limited source = %d", res.StatusCode)
	}
	if got := call(e.plain.token, "203.0.113.7"); got != 200 {
		t.Fatalf("device token from the limited source = %d", got)
	}
	if got := call(k.Secret, "203.0.113.7"); got != 200 {
		t.Fatalf("working key from the limited source = %d", got)
	}
	if got := call("re_wrong", "198.51.100.1"); got != 401 {
		t.Fatalf("another source = %d", got)
	}
}
