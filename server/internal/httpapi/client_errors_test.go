package httpapi_test

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

func clientError(id uid.ID, msg string) map[string]any {
	return map[string]any{"id": id, "at": "2026-03-01T12:00:00Z", "message": msg, "context": "home"}
}

func clientErrors(entries ...map[string]any) map[string]any {
	es := make([]any, len(entries))
	for i, x := range entries {
		es[i] = x
	}
	return map[string]any{"appVersion": "1.4.7", "osVersion": "iOS 27.1", "entries": es}
}

func (e *env) clientLogs(query string) []api.LogEntry {
	e.t.Helper()
	var p api.LogEntryPage
	e.expect(200, "GET", "/logs?source=client"+query, e.admin.token, nil, &p)
	return p.Items
}

// Each error is stored once however often it is sent, as the caller's
// device and profile, and the admin's Logs list and download show it.
func TestClientErrorsStoreOnceAsTheCaller(t *testing.T) {
	e := newEnv(t)
	first, second := uid.New(), uid.New()
	detail := map[string]any{"id": second, "at": time.Now().Add(time.Hour).UTC(), "message": "Could not load details",
		"context": "details", "detail": "TypeError: x is undefined\n  at render (details.ts:12)"}
	body := clientErrors(clientError(first, "Home failed to load"), detail)
	before := time.Now()
	e.expect(204, "POST", "/client-errors", e.plain.token, body, nil)
	e.expect(204, "POST", "/client-errors", e.plain.token, body, nil)
	if n := e.count(`SELECT COUNT(*) FROM client_log_entry`); n != 2 {
		t.Fatalf("stored %d", n)
	}
	got := e.clientLogs("")
	if len(got) != 2 {
		t.Fatalf("%+v", got)
	}
	newest := got[0]
	if newest.Id != second || newest.Level != api.LogLevelError || newest.Source != "client" || newest.Message != "Could not load details" ||
		newest.At.Before(before) || newest.At.After(time.Now()) {
		t.Fatalf("a future at is now: %+v", newest)
	}
	c := newest.Client
	if c == nil || c.Platform != api.PlatformWeb || c.AppVersion != "1.4.7" || c.OsVersion != "iOS 27.1" || c.Context != "details" ||
		deref(c.Detail) != "TypeError: x is undefined\n  at render (details.ts:12)" || *c.DeviceId != e.plain.deviceID ||
		deref(c.DeviceName) != "Laptop" || *c.ProfileId != e.plain.account.ID || deref(c.ProfileName) != e.plain.account.Name {
		t.Fatalf("origin: %+v", c)
	}
	if !got[1].At.Equal(time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)) {
		t.Fatalf("at: %v", got[1].At)
	}
	if n := len(e.clientLogs("&platform=web")); n != 2 {
		t.Errorf("platform web: %d", n)
	}
	if n := len(e.clientLogs("&platform=ios")); n != 0 {
		t.Errorf("platform ios: %d", n)
	}
	var server api.LogEntryPage
	e.expect(200, "GET", "/logs?source=scan", e.admin.token, nil, &server)
	if len(server.Items) != 0 {
		t.Errorf("source scan: %+v", server.Items)
	}
	_, raw := e.do("GET", "/logs/download?source=client", e.admin.token, nil, nil)
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 2 || lines[0] != "2026-03-01T12:00:00Z ERROR client Home failed to load | web 1.4.7 on iOS 27.1 | context: home | device: Laptop | profile: plain@example.test" ||
		!strings.HasSuffix(lines[1], " | context: details | device: Laptop | profile: plain@example.test | detail: TypeError: x is undefined   at render (details.ts:12)") {
		t.Fatalf("download: %q", raw)
	}
}

// Credentials the server recognizes are redacted and control characters
// escaped before anything is stored; a detail keeps its lines.
func TestClientErrorsScrubTheirText(t *testing.T) {
	e := newEnv(t)
	x := clientError(uid.New(), "GET /api/v2/streams/SECRET1/index.m3u8?token=SECRET2 failed\x1b[2J")
	x["context"] = "player\r\nlevel=ERROR"
	x["detail"] = "Authorization: Bearer SECRET3\nline two"
	e.expect(204, "POST", "/client-errors", e.plain.token, clientErrors(x), nil)
	got := e.clientLogs("")[0]
	all := got.Message + got.Client.Context + deref(got.Client.Detail)
	for _, s := range []string{"SECRET1", "SECRET2", "SECRET3", "\x1b", "\r"} {
		if strings.Contains(all, s) {
			t.Errorf("stored %q", s)
		}
	}
	if strings.Contains(got.Client.Context, "\n") || !strings.Contains(deref(got.Client.Detail), "\nline two") {
		t.Errorf("context %q detail %q", got.Client.Context, deref(got.Client.Detail))
	}
}

// Every bound the spec states is enforced at the boundary with the shared
// error shape, and nothing of a refused batch is stored.
func TestClientErrorsRefuseMalformedInput(t *testing.T) {
	e := newEnv(t)
	with := func(k string, v any) map[string]any {
		x := clientError(uid.New(), "m")
		x[k] = v
		return clientErrors(x)
	}
	many := make([]map[string]any, 26)
	for i := range many {
		many[i] = clientError(uid.New(), "m")
	}
	batch := func(k string, v any) map[string]any {
		b := clientErrors(clientError(uid.New(), "m"))
		b[k] = v
		return b
	}
	noContext := clientError(uid.New(), "m")
	delete(noContext, "context")
	for name, body := range map[string]any{
		"no entries":       map[string]any{"appVersion": "1", "osVersion": "x", "entries": []any{}},
		"26 entries":       clientErrors(many...),
		"empty message":    with("message", ""),
		"empty context":    with("context", ""),
		"no context":       clientErrors(noContext),
		"id not a UUIDv7":  with("id", "00000000-0000-4000-8000-000000000001"),
		"at not a time":    with("at", "yesterday"),
		"no appVersion":    map[string]any{"osVersion": "x", "entries": []any{clientError(uid.New(), "m")}},
		"empty osVersion":  batch("osVersion", ""),
		"entries not list": batch("entries", "x"),
	} {
		if got, raw := e.do("POST", "/client-errors", e.plain.token, body, nil); got != 400 || !strings.Contains(string(raw), `"bad_request"`) {
			t.Errorf("%s: %d %s", name, got, raw)
		}
	}
	if got, _, raw := e.send("POST", "/client-errors", e.plain.token, "application/json", []byte(`{"appVersion":`)); got != 400 {
		t.Errorf("not JSON: %d %s", got, raw)
	}
	e.expect(413, "POST", "/client-errors", e.plain.token, with("detail", strings.Repeat("d", 1<<20)), nil)
	e.expect(401, "POST", "/client-errors", "", clientErrors(clientError(uid.New(), "m")), nil)
	if n := e.count(`SELECT COUNT(*) FROM log_entry WHERE source = 'client'`); n != 0 {
		t.Fatalf("stored %d", n)
	}
}

// Text past a stored length is cut to it in whole characters, after it is
// scrubbed and escaped, rather than refused.
func TestClientErrorsCutLongText(t *testing.T) {
	e := newEnv(t)
	face := "😀"
	x := clientError(uid.New(), strings.Repeat(face, 1001))
	token := "q0Lh8bW-3Zr_1nV5cXk9dYp2sTf6gJm4aHe7uNo0iRw" //nolint:gosec // a made-up token
	x["context"], x["detail"] = strings.Repeat("\x01", 30), strings.Repeat("é", 3990)+" "+token
	body := clientErrors(x)
	body["appVersion"], body["osVersion"] = strings.Repeat("1.", 33), strings.Repeat("o ", 129)
	e.expect(204, "POST", "/client-errors", e.plain.token, body, nil)
	got := e.clientLogs("")[0]
	c := got.Client
	for name, v := range map[string]struct {
		s string
		n int
	}{"message": {got.Message, 1000}, "context": {c.Context, 100}, "detail": {deref(c.Detail), 4000},
		"appVersion": {c.AppVersion, 64}, "osVersion": {c.OsVersion, 256}} {
		if n := utf8.RuneCountInString(v.s); n != v.n || !utf8.ValidString(v.s) {
			t.Errorf("%s: %d characters, valid %v", name, n, utf8.ValidString(v.s))
		}
	}
	if got.Message != strings.Repeat(face, 1000) || c.Context != strings.Repeat(`\x01`, 25) || strings.Contains(deref(c.Detail), token[:9]) {
		t.Errorf("not scrubbed and escaped before it was cut: context %q detail ending %q", c.Context, deref(c.Detail)[7980:])
	}
}

// What any client scrubbed before sending, the server scrubs from text sent
// as it is: each client's own cases, as message, context and detail alike.
func TestClientErrorsScrubWhatClientsDid(t *testing.T) {
	e := newEnv(t)
	roku := "q0Lh8bW-3Zr_1nV5cXk9dYp2sTf6gJm4aHe7uNo0iRw"
	android := "Zq3kP9xW2mN7vB4cR8tY1uI6oL5aS0dF2gH4jK7lQ9e"
	id := "0195f2a4-7b1c-7d2e-8f3a-123456789abc"
	trace := "item " + id + "; at enterprises.legitimate.rabbitears.api.apis.PlaylistsApi.listPlaylistEntriesWithHttpInfo"
	cases := map[string]string{ //nolint:gosec // made-up credentials
		// Roku
		"GET https://alice:hunter2@media.example.com:8477/api/v2/items?x=1&token=abc#top failed": "GET https://media.example.com:8477/api/v2/items failed",
		"at http://10.0.0.5:8477/a/b.":                       "at http://10.0.0.5:8477/a/b.",
		"two http://a.lan/x?k=1 and HTTP://u@b.lan?k=2":      "two http://a.lan/x and HTTP://b.lan",
		"from /api/v2/streams/Zk9x_secret/0/2/7.ts":          "from /api/v2/streams/[redacted]/0/2/7.ts",
		"Authorization: Bearer " + roku:                      "Authorization: Bearer [redacted]",
		"token " + roku + " expired":                         "token [redacted] expired",
		"No account for jo.smith+tv@example.co.uk.":          "No account for [email].",
		"getItem " + id + " 404":                             "getItem " + id + " 404",
		"No account for a@b.io":                              "No account for [email]",
		"Bearer abc":                                         "Bearer [redacted]",
		"key " + strings.Repeat("abcdefghij", 4) + " issued": "key [redacted] issued",
		// Android
		"GET https://ada:secret@media.example.com/api/v2/items?token=abc&x=1#top failed": "GET https://media.example.com/api/v2/items failed",
		"at http://192.168.1.4:8477/health?k=v.":                                         "at http://192.168.1.4:8477/health.",
		"token " + android + " refused":                                                  "token [redacted] refused",
		"/api/v2/streams/0123456789abcdef0123456789abcdef/index":                         "/api/v2/streams/[redacted]/index",
		"no account for ada.l+tv@example.co.uk here":                                     "no account for [email] here",
		"sent to a@b.example":                                                            "sent to [email]",
		"Bearer abc.def":                                                                 "Bearer [redacted]",
		"run " + strings.Repeat("ab1", 11) + " failed":                                   "run [redacted] failed",
		trace: trace,
		// Apple
		"http://rabbit.local/api/v2/me?cursor=5":             "http://rabbit.local/api/v2/me",
		"fetching /api/v2/streams/k3y-S3cret/e1/master.m3u8": "fetching /api/v2/streams/[redacted]/e1/master.m3u8",
		"live /api/v2/channels/ch4nKey/live.m3u8":            "live /api/v2/channels/[redacted]/live.m3u8",
		"Authorization: Bearer abc.def-123":                  "Authorization: Bearer [redacted]",
		"sent pin=1234 and password=pw secret":               "sent pin=[redacted] and password=[redacted] secret",
		"bad answer from https://x.example/a?token=t":        "bad answer from https://x.example/a",
		"item 0190a8f2-3c4d-7e5f-8a9b-0c1d2e3f4a5b at 12:00": "item 0190a8f2-3c4d-7e5f-8a9b-0c1d2e3f4a5b at 12:00",
		"(see https://x.example/a?b=c)":                      "(see https://x.example/a)",
	}
	var es []map[string]any
	for in := range cases {
		x := clientError(uid.New(), in)
		x["context"], x["detail"] = in, in
		es = append(es, x)
	}
	for len(es) > 0 {
		n := min(len(es), 25)
		e.expect(204, "POST", "/client-errors", e.plain.token, clientErrors(es[:n]...), nil)
		es = es[n:]
	}
	got := map[string]api.LogEntry{}
	for _, x := range e.clientLogs("&limit=100") {
		got[x.Message] = x
	}
	for in, want := range cases {
		x, ok := got[want]
		if !ok {
			t.Errorf("%q: not stored as %q", in, want)
			continue
		}
		if x.Client.Context != want[:min(len(want), 100)] || deref(x.Client.Detail) != want {
			t.Errorf("%q: context %q detail %q", in, x.Client.Context, deref(x.Client.Detail))
		}
	}
}

// An entry sent without an id is given one; each such entry is stored,
// however alike, as nothing marks it as sent before.
func TestClientErrorsWithoutIdGetOne(t *testing.T) {
	e := newEnv(t)
	x := clientError(uid.New(), "No id")
	delete(x, "id")
	body := clientErrors(x, x)
	e.expect(204, "POST", "/client-errors", e.plain.token, body, nil)
	e.expect(204, "POST", "/client-errors", e.plain.token, body, nil)
	got := e.clientLogs("")
	ids := map[uid.ID]bool{}
	for _, x := range got {
		if _, err := uid.Parse(x.Id.String()); err != nil || x.Message != "No id" {
			t.Errorf("%+v: %v", x, err)
		}
		ids[x.Id] = true
	}
	if len(got) != 4 || len(ids) != 4 {
		t.Fatalf("stored %d with %d ids", len(got), len(ids))
	}
}

// A device sends at most 100 entries an hour; past that a batch answers 429
// and stores nothing, while other devices are unaffected.
func TestClientErrorsAreLimitedPerDevice(t *testing.T) {
	e := newEnv(t)
	full := func() map[string]any {
		es := make([]map[string]any, 25)
		for i := range es {
			es[i] = clientError(uid.New(), "m")
		}
		return clientErrors(es...)
	}
	for range 4 {
		e.expect(204, "POST", "/client-errors", e.plain.token, full(), nil)
	}
	one := clientErrors(clientError(uid.New(), "one too many"))
	raw, err := json.Marshal(one)
	must(t, err)
	status, header, _ := e.send("POST", "/client-errors", e.plain.token, "application/json", raw)
	if status != 429 || header.Get("Retry-After") == "" {
		t.Fatalf("%d %v", status, header)
	}
	if n := e.count(`SELECT COUNT(*) FROM log_entry WHERE message = 'one too many'`); n != 0 {
		t.Fatal("a refused batch was stored")
	}
	e.expect(204, "POST", "/client-errors", e.admin.token, full(), nil)
	e.svc.ClientErrors.Now = func() time.Time { return time.Now().Add(time.Hour) }
	e.expect(204, "POST", "/client-errors", e.plain.token, one, nil)
}

// Queued offline, a batch replays through the sync actions path as the
// acting profile, even on a locked device; sent again under a new action,
// its entries are not stored twice, and past the limit it is rejected.
func TestClientErrorsReplay(t *testing.T) {
	e := newEnv(t)
	kid := uid.New()
	e.expect(201, "POST", "/profiles", e.plain.token, map[string]any{"id": kid, "name": "Kid", "birthday": "2018-05-01",
		"movieCeiling": "PG", "tvCeiling": "TV-Y7"}, nil)
	e.expect(204, "POST", "/me/lock", e.plain.token, nil, nil)
	id := uid.New()
	body := clientErrors(clientError(id, "Offline play failed"))
	e.accepted(e.plain, action("reportClientErrors", "POST", "/client-errors", kid, body))
	e.accepted(e.plain, action("reportClientErrors", "POST", "/client-errors", kid, body))
	got := e.clientLogs("")
	if len(got) != 1 || got[0].Id != id || *got[0].Client.ProfileId != kid || deref(got[0].Client.ProfileName) != "Kid" ||
		*got[0].Client.DeviceId != e.plain.deviceID {
		t.Fatalf("%+v", got)
	}
	e.expect(204, "POST", "/client-errors", e.plain.token, clientErrors(clientError(uid.New(), "Locked at Who's watching")), nil)
	bad := clientErrors(clientError(uid.New(), ""))
	rejected(t, e.replay(e.plain, action("reportClientErrors", "POST", "/client-errors", kid, bad))[0], "bad_request")
	es := make([]map[string]any, 25)
	for i := range es {
		es[i] = clientError(uid.New(), "m")
	}
	// Three counted so far, each sent counting: 78 after these, 103 after one more.
	for range 3 {
		e.accepted(e.plain, action("reportClientErrors", "POST", "/client-errors", kid, clientErrors(es...)))
	}
	rejected(t, e.replay(e.plain, action("reportClientErrors", "POST", "/client-errors", kid, clientErrors(es...)))[0], "too_many_requests")
}

// An entry says whether it is an error or a troubleshooting report; one
// that says nothing is an error. A report is never hidden by a minimum
// level, and level=troubleshooting lists only reports.
func TestClientErrorsTakeATroubleshootingLevel(t *testing.T) {
	e := newEnv(t)
	report, plain, bad := uid.New(), uid.New(), uid.New()
	r := clientError(report, "Troubleshooting report")
	r["level"] = "troubleshooting"
	r["detail"] = "Server: ok\nQueue: 0\nline three"
	e.expect(204, "POST", "/client-errors", e.plain.token, clientErrors(r, clientError(plain, "Home failed")), nil)
	levels := func(q string) map[uid.ID]api.LogLevel {
		out := map[uid.ID]api.LogLevel{}
		for _, x := range e.clientLogs(q) {
			out[x.Id] = x.Level
		}
		return out
	}
	for q, want := range map[string]int{"": 2, "&level=error": 2, "&level=troubleshooting": 1} {
		if got := levels(q); len(got) != want || got[report] != api.LogLevelTroubleshooting || (want == 2 && got[plain] != api.LogLevelError) {
			t.Errorf("%q: %v", q, got)
		}
	}
	if d := e.clientLogs("&level=troubleshooting")[0].Client.Detail; deref(d) != "Server: ok\nQueue: 0\nline three" {
		t.Errorf("detail %q", deref(d))
	}
	_, raw := e.do("GET", "/logs/download?level=troubleshooting", e.admin.token, nil, nil)
	if !strings.Contains(string(raw), " TROUBLESHOOTING client Troubleshooting report | ") || strings.Contains(string(raw), "Home failed") {
		t.Errorf("download: %q", raw)
	}
	x := clientError(bad, "m")
	x["level"] = "debug"
	if got, _ := e.do("POST", "/client-errors", e.plain.token, clientErrors(x), nil); got != 400 {
		t.Errorf("a client may not report at debug: %d", got)
	}
}
