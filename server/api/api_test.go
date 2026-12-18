package api_test

import (
	"context"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/getkin/kin-openapi/openapi3filter"
	"github.com/getkin/kin-openapi/routers/gorillamux"
	"github.com/oapi-codegen/runtime"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/uid"
)

func TestSpecValidates(t *testing.T) {
	doc, err := api.GetSpec()
	if err != nil {
		t.Fatal(err)
	}
	if err := doc.Validate(context.Background()); err != nil {
		t.Fatal(err)
	}
	if doc.OpenAPI != "3.1.0" {
		t.Fatalf("openapi = %q", doc.OpenAPI)
	}
}

func TestEveryOperationHasAnID(t *testing.T) {
	doc, err := api.GetSpec()
	if err != nil {
		t.Fatal(err)
	}
	for path, item := range doc.Paths.Map() {
		for method, op := range item.Operations() {
			if op.OperationID == "" {
				t.Errorf("%s %s has no operationId", method, path)
			}
		}
	}
}

// The device cookie is an alternative to the device header exactly on the
// GET operations that answer image bytes to a device: a browser's <img>
// cannot send a header, and nothing else may be reached by the cookie.
func TestTheDeviceCookieReachesImagesOnly(t *testing.T) {
	doc, err := api.GetSpec()
	if err != nil {
		t.Fatal(err)
	}
	if s := doc.Components.SecuritySchemes["deviceCookie"]; s == nil || s.Value.Type != "apiKey" || s.Value.In != "cookie" {
		t.Fatalf("deviceCookie scheme: %+v", s)
	}
	n := 0
	for path, item := range doc.Paths.Map() {
		for method, op := range item.Operations() {
			security := doc.Security
			if op.Security != nil {
				security = *op.Security
			}
			ok200 := op.Responses.Status(200)
			image := method == http.MethodGet && ok200 != nil && slices.ContainsFunc(slices.Collect(maps.Keys(ok200.Value.Content)),
				func(mt string) bool { return strings.HasPrefix(mt, "image/") }) && len(security) > 0
			var cookie, header bool
			for _, req := range security {
				_, c := req["deviceCookie"]
				_, h := req["device"]
				cookie, header = cookie || c, header || h
			}
			if cookie != image || cookie && !header {
				t.Errorf("%s %s: image %v, cookie %v, header %v", method, path, image, cookie, header)
			}
			if cookie {
				n++
			}
		}
	}
	if n != 5 {
		t.Errorf("%d image operations take the cookie, want 5", n)
	}
}

// Queued offline writes replay only through operations marked x-replayable;
// none of them may need admin powers or an upload body, and each is sent by
// a method SyncAction allows.
func TestReplayableOperations(t *testing.T) {
	want := []string{
		"putWatchState", "deleteWatchState", "dismissWatchState", "putWatchStates", "putYouTubeChannelWatchState", "recordPlay",
		"createPlaylist", "replacePlaylist", "deletePlaylist", "addPlaylistEntry", "addPlaylistEntries", "replacePlaylistEntry",
		"removePlaylistEntry", "createPlaylistShare", "replacePlaylistShare", "deletePlaylistShare", "createPlaylistHouseholdShare",
		"replacePlaylistHouseholdShare", "deletePlaylistHouseholdShare",
		"createStation", "replaceStation", "deleteStation", "rescheduleStation",
		"allowItem", "disallowItem", "setKidsContent", "clearKidsContent", "setKidsContents", "setYouTubeChannelForKids",
		"setAudience", "clearAudience", "setAudiences",
		"setProfilePreferences", "putFavorite", "deleteFavorite", "sendFriendRequest", "deleteFriendRequest", "deleteFriend", "sendProfileOffer", "deleteProfileOffer",
		"reportClientErrors",
		"putPlaylistProgress", "deletePlaylistProgress", "putCollectionProgress", "deleteCollectionProgress",
	}
	doc, err := api.GetSpec()
	if err != nil {
		t.Fatal(err)
	}
	var methods []string
	for _, m := range doc.Components.Schemas["SyncAction"].Value.Properties["method"].Value.Enum {
		methods = append(methods, m.(string))
	}
	var got []string
	for path, item := range doc.Paths.Map() {
		for method, op := range item.Operations() {
			if op.Extensions["x-replayable"] != true {
				continue
			}
			// The embedded spec carries each operationId capitalized, as its Go name.
			got = append(got, strings.ToLower(op.OperationID[:1])+op.OperationID[1:])
			security := doc.Security
			if op.Security != nil {
				security = *op.Security
			}
			for _, req := range security {
				for _, scopes := range req {
					if slices.Contains(scopes, "admin") {
						t.Errorf("%s %s is replayable and admin-scoped", method, path)
					}
				}
			}
			if op.Extensions["x-upload"] == true {
				t.Errorf("%s %s is replayable and an upload", method, path)
			}
			if !slices.Contains(methods, method) {
				t.Errorf("%s %s is replayable by a method SyncAction does not allow", method, path)
			}
		}
	}
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("replayable:\n got %v\nwant %v", got, want)
	}
}

// No API key reaches the operations marked x-no-api-key: those that manage
// keys, set a password or PIN, decide a TV sign-in, delete an account or
// hand out a credential for a person, and those that need the calling
// device itself. Each takes a token; an operation without one ignores keys.
func TestNoAPIKeyOperations(t *testing.T) {
	want := []string{
		"listApiKeys", "listOperations", "createApiKey", "getApiKey", "rotateApiKey", "deleteApiKey",
		"previewExtension", "listExtensions", "createExtension", "getExtension", "updateExtension", "deleteExtension",
		"changePassword", "setAccountPassword", "setProfilePin", "clearProfilePin",
		"approveDeviceLink", "denyDeviceLink", "deleteAccount", "deleteOwnAccount",
		"createJoinCode", "listJoinCodes", "getJoinCode", "resendProfileJoinCode", "makeProfileAdult", "makeAccountAdult", "addHouseholdAdult",
		"getMe", "moveDevice", "lockDevice", "signOut", "createMediaCookie", "unlockProfile", "startLocalCheck",
		"startPlayback", "movePlaybackSession", "startStationPlayback", "openWatchTogether", "joinWatchTogether",
		"createDownload", "createDownloads", "listDownloads", "getDownload", "deleteDownload",
		"reportClientErrors", "listEvents", "waitSyncVersion", "replaySyncActions",
	}
	doc, err := api.GetSpec()
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for path, item := range doc.Paths.Map() {
		for method, op := range item.Operations() {
			if op.Extensions["x-no-api-key"] == nil {
				continue
			}
			got = append(got, strings.ToLower(op.OperationID[:1])+op.OperationID[1:])
			if op.Extensions["x-no-api-key"] != true || op.Security == nil && len(doc.Security) == 0 || op.Security != nil && len(*op.Security) == 0 {
				t.Errorf("%s %s: x-no-api-key is not true on an operation that takes a token", method, path)
			}
		}
	}
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("x-no-api-key:\n got %v\nwant %v", got, want)
	}
}

// The guard validates with these options before binding: an id that is not
// a canonical UUIDv7 fails in a path, a query and a body (400), and one that
// passes binds into uid.ID through UnmarshalText.
func TestIdsAreCanonicalUUIDv7(t *testing.T) {
	doc, err := api.GetSpec()
	if err != nil {
		t.Fatal(err)
	}
	router, err := gorillamux.NewRouter(doc)
	if err != nil {
		t.Fatal(err)
	}
	validate := func(method, target, body string) error {
		var r *http.Request
		if body == "" {
			r = httptest.NewRequest(method, target, nil)
		} else {
			r = httptest.NewRequest(method, target, strings.NewReader(body))
			r.Header.Set("Content-Type", "application/json")
		}
		route, params, err := router.FindRoute(r)
		if err != nil {
			t.Fatalf("%s %s: %v", method, target, err)
		}
		return openapi3filter.ValidateRequest(context.Background(), &openapi3filter.RequestValidationInput{
			Request: r, PathParams: params, Route: route,
			Options: &openapi3filter.Options{AuthenticationFunc: openapi3filter.NoopAuthenticationFunc, MultiError: true},
		})
	}
	good := uid.New().String()
	for _, id := range []string{good, uid.N(1).String()} {
		if err := validate("GET", "/api/v2/profiles/"+id, ""); err != nil {
			t.Errorf("path %s: %v", id, err)
		}
		if err := validate("GET", "/api/v2/items?libraryId="+id, ""); err != nil {
			t.Errorf("query %s: %v", id, err)
		}
		if err := validate("POST", "/api/v2/profiles/"+good+"/playlists", `{"name":"x","kind":"movies","id":"`+id+`"}`); err != nil {
			t.Errorf("body %s: %v", id, err)
		}
	}
	bad := []string{
		"1",
		strings.ToUpper(good),
		"6ba7b810-9dad-41d1-80b4-00c04fd430c8", // version 4
		"01936f0e-7c3a-7b2d-1e41-5a8c0d2f6b19", // variant 0xxx
		"01936f0e7c3a7b2d9e415a8c0d2f6b19",
		"{" + good + "}",
	}
	for _, id := range bad {
		if validate("GET", "/api/v2/profiles/"+id, "") == nil {
			t.Errorf("path %s passed", id)
		}
		if validate("GET", "/api/v2/items?libraryId="+id, "") == nil {
			t.Errorf("query %s passed", id)
		}
		if validate("POST", "/api/v2/profiles/"+good+"/playlists", `{"name":"x","kind":"movies","id":"`+id+`"}`) == nil {
			t.Errorf("body %s passed", id)
		}
	}
	if validate("POST", "/api/v2/profiles/"+good+"/playlists", `{"name":"x","kind":"movies","id":1}`) == nil {
		t.Error("integer id passed")
	}

	var path api.Id
	if err := runtime.BindStyledParameterWithOptions("simple", "profileId", good, &path, runtime.BindStyledParameterOptions{
		ParamLocation: runtime.ParamLocationPath, Required: true, Type: "string", Format: "uuid", ValueIsUnescaped: true,
	}); err != nil || path.String() != good {
		t.Errorf("path bound %v, %v", path, err)
	}
	var query *api.Id
	if err := runtime.BindQueryParameterWithOptions("form", true, false, "libraryId", url.Values{"libraryId": {good}}, &query,
		runtime.BindQueryParameterOptions{Type: "string", Format: "uuid"}); err != nil || query == nil || query.String() != good {
		t.Errorf("query bound %v, %v", query, err)
	}
}

// SyncScalar declares no type: a type list is OpenAPI 3.1's, and
// generators that read one type only could not decode the others. The
// validator holds a key to its length and refuses null, an untyped schema
// not being nullable; replaySyncActions refuses the other non-scalars.
func TestSyncScalarsAreUntyped(t *testing.T) {
	doc, err := api.GetSpec()
	if err != nil {
		t.Fatal(err)
	}
	if typ := doc.Components.Schemas["SyncScalar"].Value.Type; typ != nil && len(*typ) > 0 {
		t.Errorf("SyncScalar is of type %v", *typ)
	}
	touched := doc.Components.Schemas["SyncTouched"].Value
	for _, key := range [][]any{{1.0}, {2.5, "tmdb"}, {true}, {map[string]any{}}, {[]any{1.0}}} {
		if err := touched.VisitJSON(map[string]any{"table": "item_genre", "key": key}); err != nil {
			t.Errorf("key %v: %v", key, err)
		}
	}
	for _, key := range [][]any{{}, {1.0, nil}, {1.0, 2.0, 3.0, 4.0}} {
		if err := touched.VisitJSON(map[string]any{"table": "item_genre", "key": key}); err == nil {
			t.Errorf("key %v passed", key)
		}
	}
}

// Everything the spec deprecates is listed in deprecations.md, by its
// operation id, the name of its field or schema, or its operation id and
// parameter name.
func TestEveryDeprecationIsListed(t *testing.T) {
	doc, err := api.GetSpec()
	if err != nil {
		t.Fatal(err)
	}
	listed, err := os.ReadFile("../../docs/deprecations.md")
	if err != nil {
		t.Fatal(err)
	}
	want := func(name string) {
		if !strings.Contains(string(listed), "`"+name+"`") && !strings.Contains(string(listed), "."+name+"`") {
			t.Errorf("deprecations.md does not list %s", name)
		}
	}
	reason := func(name string, ext map[string]any) {
		if r, _ := ext["x-deprecated-reason"].(string); r == "" {
			t.Errorf("%s is deprecated with no x-deprecated-reason", name)
		}
	}
	n := 0
	for _, item := range doc.Paths.Map() {
		for _, op := range item.Operations() {
			// The embedded spec capitalizes operation ids.
			id := strings.ToLower(op.OperationID[:1]) + op.OperationID[1:]
			if op.Deprecated {
				n++
				reason(op.OperationID, op.Extensions)
				want(id)
			}
			for _, p := range op.Parameters {
				if p.Value.Deprecated {
					n++
					reason(id+"."+p.Value.Name, p.Value.Extensions)
					want(id + "." + p.Value.Name)
				}
			}
		}
	}
	for name, s := range doc.Components.Schemas {
		if s.Value.Deprecated {
			n++
			want(name)
			reason(name, s.Value.Extensions)
		}
		for field, p := range s.Value.Properties {
			if p.Value.Deprecated {
				n++
				want(name + "." + field)
				reason(name+"."+field, p.Value.Extensions)
			}
		}
	}
	// OpenAPI gives a security scheme no deprecated field.
	for name, s := range doc.Components.SecuritySchemes {
		if s.Value.Extensions["x-deprecated"] == true {
			n++
			want(name)
			reason(name, s.Value.Extensions)
		}
	}
	if n == 0 {
		t.Fatal("the spec deprecates nothing, so this test reads it wrongly")
	}
}
