package httpapi_test

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// pad surrounds a name with the Unicode whitespace a client may send.
func pad(s string) string { return " \t " + s + "　\n " }

// blank is a name of nothing but whitespace.
const blank = " \t 　\n "

// trimmed lists, per operation, the request body properties the spec marks
// x-trim, so marking or unmarking one is a decision this test records.
var trimmed = map[string][]string{
	"acceptJoin":           {"deviceName", "name"},
	"addHouseholdAdult":    {"name"},
	"createAccount":        {"name"},
	"createApiKey":         {"name"},
	"createDeviceLink":     {"deviceName"},
	"createGenre":          {"name"},
	"createHousehold":      {"name"},
	"createItem":           {"parsedTitle"},
	"createLibrary":        {"name"},
	"createOccasion":       {"name"},
	"createPerson":         {"name"},
	"createPlaylist":       {"name"},
	"createProfile":        {"name"},
	"createHouseholdAdult": {"name"},
	"createHouseholdKid":   {"name"},
	"createSsoProvider":    {"name"},
	"createStation":        {"name"},
	"createTask":           {"name"},
	"createWebhook":        {"name"},
	"exchangeSsoCode":      {"deviceName"},
	"renameHousehold":      {"name"},
	"replaceAccount":       {"name"},
	"replaceDevice":        {"name"},
	"replaceGenre":         {"name"},
	"replaceHousehold":     {"name"},
	"replaceItem":          {"parsedTitle"},
	"replaceLibrary":       {"name"},
	"replaceOccasion":      {"name"},
	"replacePerson":        {"name"},
	"replacePlaylist":      {"name"},
	"replaceProfile":       {"name"},
	"replaceSettings":      {"serverName"},
	"replaceSsoProvider":   {"name"},
	"replaceStation":       {"name"},
	"replaceTask":          {"name"},
	"resetPassword":        {"deviceName"},
	"setup":                {"deviceName", "name", "serverName"},
	"signIn":               {"deviceName"},
	"updateWebhook":        {"name"},
}

// Every property marked x-trim refuses a value of only whitespace with 400
// naming it, on every operation that takes it.
func TestEveryTrimmedNameRefusesOnlyWhitespace(t *testing.T) {
	doc, err := api.GetSpec()
	must(t, err)
	e := newEnv(t)
	found := map[string][]string{}
	for path, item := range doc.Paths.Map() {
		for method, op := range item.Operations() {
			if op.RequestBody == nil || op.RequestBody.Value.Content.Get("application/json") == nil {
				continue
			}
			s := op.RequestBody.Value.Content.Get("application/json").Schema.Value
			for name, p := range s.Properties {
				if p.Value.Extensions["x-trim"] == true {
					id := strings.ToLower(op.OperationID[:1]) + op.OperationID[1:]
					found[id] = append(found[id], name)
				}
			}
			id := strings.ToLower(op.OperationID[:1]) + op.OperationID[1:]
			slices.Sort(found[id])
			for _, name := range found[id] {
				t.Run(op.OperationID+"."+name, func(t *testing.T) {
					p := pathParam.ReplaceAllStringFunc(path, func(string) string { return uid.New().String() })
					raw := e.expect(400, method, p, e.admin.token, map[string]any{name: blank}, nil)
					if !namesField(t, raw, name) {
						t.Fatalf("%s %s: no error for %s: %s", method, p, name, raw)
					}
				})
			}
		}
	}
	for op := range found {
		if len(found[op]) == 0 {
			delete(found, op)
		}
	}
	if fmt.Sprint(found) != fmt.Sprint(trimmed) {
		t.Fatalf("x-trim marks %v, want %v", found, trimmed)
	}
}

func namesField(t *testing.T, raw []byte, field string) bool {
	t.Helper()
	var er api.Error
	must(t, json.Unmarshal(raw, &er))
	// kin-openapi words a length error two ways, by whether other problems
	// came with it.
	return er.Fields != nil && slices.ContainsFunc(*er.Fields, func(f api.FieldError) bool {
		return f.Field == field && (strings.Contains(f.Message, "minimum string length") || strings.Contains(f.Message, "minLength")) ||
			strings.Contains(f.Message, "'/"+field+"': minLength")
	})
}

// Each name is stored trimmed, the length limit applying to what is left.
func TestNamesAreStoredTrimmed(t *testing.T) {
	e := newEnv(t)
	e.withPassword(e.plain)
	k := e.kid(e.plain, "Kid")
	var adult api.Account
	e.expect(201, "POST", "/accounts", e.admin.token, map[string]any{"kind": "adult", "email": "h@example.test", "name": "H"}, &adult)
	_, join := e.addAdult("bea@example.test", 0)
	lib := e.library("movies")
	me := itoa(e.plain.account.ID)
	long := strings.Repeat("x", 100)
	cases := []struct {
		op, method, path, token string
		body                    map[string]any
		field, table, column    string
	}{
		{"renameHousehold", "PUT", "/household", e.plain.token, nil, "name", "household", "name"},
		{"replaceHousehold", "PUT", "/households/" + itoa(e.plain.household.ID), e.admin.token,
			map[string]any{"adultId": e.plain.account.ID}, "name", "household", "name"},
		{"createHousehold", "POST", "/households", e.admin.token, map[string]any{"adultId": adult.Id}, "name", "household", "name"},
		{"createAccount", "POST", "/accounts", e.admin.token, map[string]any{"kind": "adult", "email": "n@example.test"}, "name", "account", "name"},
		{"replaceAccount", "PUT", "/accounts/" + me, e.admin.token, map[string]any{"kind": "adult", "email": e.plain.account.Email}, "name", "account", "name"},
		{"createProfile", "POST", "/profiles", e.plain.token, map[string]any{"birthday": "2018-05-01"}, "name", "account", "name"},
		{"replaceProfile", "PUT", "/profiles/" + itoa(k.Id), e.plain.token, map[string]any{"birthday": "2018-05-01"}, "name", "account", "name"},
		{"addHouseholdAdult", "POST", "/household/adults", e.plain.token, map[string]any{"email": "cy@example.test"}, "name", "account", "name"},
		{"createHouseholdAdult", "POST", "/households/" + itoa(e.plain.household.ID) + "/adults", e.admin.token,
			map[string]any{"email": "dee@example.test"}, "name", "account", "name"},
		{"createHouseholdKid", "POST", "/households/" + itoa(e.plain.household.ID) + "/kids", e.admin.token,
			map[string]any{"birthday": "2018-05-01"}, "name", "account", "name"},
		{"createApiKey", "POST", "/api-keys", e.admin.token, map[string]any{"access": "read"}, "name", "api_key", "name"},
		{"createWebhook", "POST", "/webhooks", e.admin.token, map[string]any{"url": "https://example.test/h", "kinds": []string{}}, "name", "webhook", "name"},
		{"replaceDevice", "PUT", "/devices/" + itoa(e.plain.deviceID), e.admin.token, nil, "name", "device", "name"},
		{"createGenre", "POST", "/genres", e.admin.token, nil, "name", "genre", "name"},
		{"createLibrary", "POST", "/libraries", e.admin.token, map[string]any{"kind": "movies"}, "name", "library", "name"},
		{"createItem", "POST", "/items", e.admin.token, map[string]any{"libraryId": lib, "kind": "movie"}, "parsedTitle", "item", "parsed_title"},
		{"createOccasion", "POST", "/occasions", e.admin.token, map[string]any{"month": 2, "day": 29, "daysBefore": 0, "daysAfter": 0,
			"keywordIds": []int64{}}, "name", "occasion", "name"},
		{"createPerson", "POST", "/people", e.admin.token, nil, "name", "person", "name"},
		{"createPlaylist", "POST", "/profiles/" + me + "/playlists", e.plain.token, map[string]any{"kind": "movies"}, "name", "playlist", "name"},
		{"createStation", "POST", "/stations", e.plain.token, map[string]any{"kind": "movies"}, "name", "station", "name"},
		{"createTask", "POST", "/tasks", e.admin.token, map[string]any{"kind": "scan"}, "name", "task", "name"},
		{"replaceSettings", "PUT", "/settings", e.admin.token, nil, "serverName", "server_info", "name"},
		{"signIn", "POST", "/auth/sign-in", "", map[string]any{"email": e.plain.account.Email, "password": password, "platform": "web"},
			"deviceName", "device", "name"},
		{"acceptJoin", "POST", "/join/" + join.Code, "", map[string]any{"name": pad("Joined"), "password": password, "platform": "web"},
			"deviceName", "device", "name"},
		{"createDeviceLink", "POST", "/device-links", "", map[string]any{"platform": "roku"}, "deviceName", "device_link", "device_name"},
	}
	for i, c := range cases {
		t.Run(c.op, func(t *testing.T) {
			// The longest name allowed, once trimmed, fits however much
			// whitespace surrounds it.
			name := fmt.Sprintf("N%d", i)
			if c.op == "renameHousehold" {
				name = long
			}
			body := map[string]any{c.field: pad(name)}
			for k, v := range c.body {
				body[k] = v
			}
			if code, raw := e.do(c.method, c.path, c.token, body, nil); code >= 300 {
				t.Fatalf("%s %s = %d: %s", c.method, c.path, code, raw)
			}
			var n int
			must(t, e.db.QueryRow(`SELECT count(*) FROM `+c.table+` WHERE `+c.column+` = ?`, name).Scan(&n))
			if n != 1 {
				t.Fatalf("%d rows of %s.%s = %q", n, c.table, c.column, name)
			}
		})
	}
	if n := e.count(`SELECT count(*) FROM account WHERE name = 'Joined'`); n != 1 {
		t.Fatalf("%d accounts named Joined", n)
	}
}

// A name replayed from a client's queue is trimmed as one sent live, and
// one of only whitespace is rejected with the code a live call gets.
func TestReplayedNamesAreTrimmed(t *testing.T) {
	e := newEnv(t)
	me := e.plain.account.ID
	lists := "/profiles/" + itoa(me) + "/playlists"
	res := e.replay(e.plain,
		action("createPlaylist", "POST", lists, me, map[string]any{"name": pad("Road Trip"), "kind": "movies"}),
		action("createPlaylist", "POST", lists, me, map[string]any{"name": blank, "kind": "movies"}))
	if len(res) != 2 || res[0].Result != api.Accepted {
		t.Fatalf("%+v", res)
	}
	rejected(t, res[1], string(api.ErrorCodeBadRequest))
	if n := e.count(`SELECT count(*) FROM playlist WHERE account_id = ? AND name = 'Road Trip'`, me); n != 1 {
		t.Fatalf("%d playlists named Road Trip", n)
	}
	if n := e.count(`SELECT count(*) FROM playlist WHERE account_id = ? AND trim(name) = ''`, me); n != 0 {
		t.Fatalf("%d blank playlists", n)
	}
}
