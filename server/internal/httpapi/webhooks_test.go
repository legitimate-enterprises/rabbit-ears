package httpapi_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/live"
	"github.com/rabbitears-media/server/server/internal/uid"
	"github.com/rabbitears-media/server/server/internal/webhook"
)

// delivered is one POST a receiver saw.
type delivered struct {
	signature string
	body      []byte
}

// receiver answers each POST with status and reports it.
func receiver(t *testing.T, status int) (*httptest.Server, chan delivered) {
	t.Helper()
	ch := make(chan delivered, 16)
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		ch <- delivered{r.Header.Get("X-Rabbit-Ears-Signature"), b}
		w.WriteHeader(status)
	}))
	t.Cleanup(s.Close)
	return s, ch
}

func (e *env) deliveries(t *testing.T) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	wg.Go(func() { e.svc.Webhooks.Run(ctx) })
	t.Cleanup(func() { cancel(); wg.Wait() })
}

func take(t *testing.T, ch chan delivered) delivered {
	t.Helper()
	select {
	case d := <-ch:
		return d
	case <-time.After(3 * time.Second):
		t.Fatal("nothing delivered")
		return delivered{}
	}
}

// signedWith reports whether d's signature is what secret gives its body.
func (d delivered) signedWith(secret string) bool {
	secs, _, _ := strings.Cut(strings.TrimPrefix(d.signature, "t="), ",")
	n, _ := strconv.ParseInt(secs, 10, 64)
	return d.signature == webhook.Sign(secret, time.Unix(n, 0), d.body)
}

func TestWebhookLifecycle(t *testing.T) {
	e := newEnv(t)
	e.deliveries(t)
	s, ch := receiver(t, 200)
	id := uid.New()
	var made api.WebhookSecret
	raw := e.expect(201, "POST", "/webhooks", e.admin.token,
		map[string]any{"id": id, "name": "Hook", "url": s.URL, "kinds": []string{"library", "playlist"}}, &made)
	w := made.Webhook
	if w.Id != id || w.Name != "Hook" || w.Url != s.URL || !w.Enabled || len(w.Kinds) != 2 || w.LastAttemptAt != nil || w.LastStatus != nil ||
		w.CreatedBy == nil || *w.CreatedBy != e.admin.account.ID {
		t.Fatalf("%s", raw)
	}
	if !strings.HasPrefix(made.Secret, "whsec_") || len(made.Secret) != 49 {
		t.Fatalf("secret %q", made.Secret)
	}
	e.expect(409, "POST", "/webhooks", e.admin.token, map[string]any{"id": id, "name": "Again", "url": s.URL, "kinds": []string{}}, nil)
	e.expect(403, "POST", "/webhooks", e.plain.token, map[string]any{"name": "Mine", "url": s.URL, "kinds": []string{}}, nil)

	// No response but the one-time one carries the secret.
	var page api.WebhookPage
	list := e.expect(200, "GET", "/webhooks", e.admin.token, nil, &page)
	one := e.expect(200, "GET", "/webhooks/"+itoa(id), e.admin.token, nil, nil)
	for _, b := range [][]byte{list, one} {
		if strings.Contains(string(b), made.Secret) || strings.Contains(string(b), "secret") {
			t.Fatalf("secret served: %s", b)
		}
	}
	if len(page.Items) != 1 || page.Items[0].Id != id {
		t.Fatalf("%+v", page)
	}

	e.svc.Events.Publish(live.Event{Kind: live.Library})
	first := take(t, ch)
	if !first.signedWith(made.Secret) {
		t.Fatalf("signature %s", first.signature)
	}
	e.expect(200, "GET", "/webhooks/"+itoa(id), e.admin.token, nil, &w)
	deadline := time.Now().Add(2 * time.Second)
	for w.LastStatus == nil && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
		e.expect(200, "GET", "/webhooks/"+itoa(id), e.admin.token, nil, &w)
	}
	if w.LastStatus == nil || *w.LastStatus != 200 || w.LastAttemptAt == nil || w.LastError != "" {
		t.Fatalf("the attempt is not shown: %+v", w)
	}

	// Update replaces the kinds at once and keeps the secret.
	e.expect(400, "PUT", "/webhooks/"+itoa(id), e.admin.token, map[string]any{"id": uid.New(), "name": "X", "url": s.URL, "kinds": []string{}}, nil)
	var up api.Webhook
	e.expect(200, "PUT", "/webhooks/"+itoa(id), e.admin.token,
		map[string]any{"name": "Renamed", "url": s.URL, "enabled": true, "kinds": []string{"station"}}, &up)
	if up.Name != "Renamed" || len(up.Kinds) != 1 || up.Kinds[0] != api.EventKind("station") || up.ModifiedBy == nil {
		t.Fatalf("%+v", up)
	}
	e.svc.Events.Publish(live.Event{Kind: live.Library})
	e.svc.Events.Publish(live.Event{Kind: live.Station})
	if d := take(t, ch); !strings.Contains(string(d.body), `"kind":"station"`) || !d.signedWith(made.Secret) {
		t.Fatalf("%s", d.body)
	}

	// Rotating changes the signature a receiver sees.
	var rotated api.WebhookSecret
	e.expect(200, "POST", "/webhooks/"+itoa(id)+"/rotate", e.admin.token, nil, &rotated)
	if rotated.Secret == made.Secret || !strings.HasPrefix(rotated.Secret, "whsec_") || rotated.Webhook.Id != id {
		t.Fatalf("%+v", rotated)
	}
	e.svc.Events.Publish(live.Event{Kind: live.Station})
	if d := take(t, ch); !d.signedWith(rotated.Secret) || d.signedWith(made.Secret) {
		t.Fatalf("still signed with the old secret: %s", d.signature)
	}

	e.expect(204, "DELETE", "/webhooks/"+itoa(id), e.admin.token, nil, nil)
	e.expect(404, "GET", "/webhooks/"+itoa(id), e.admin.token, nil, nil)
	e.expect(404, "DELETE", "/webhooks/"+itoa(id), e.admin.token, nil, nil)
	e.expect(404, "POST", "/webhooks/"+itoa(id)+"/rotate", e.admin.token, nil, nil)
	e.svc.Events.Publish(live.Event{Kind: live.Station})
	select {
	case d := <-ch:
		t.Fatalf("a deleted webhook delivered: %s", d.body)
	case <-time.After(150 * time.Millisecond):
	}
}

func TestWebhookInputIsValidated(t *testing.T) {
	e := newEnv(t)
	ok := map[string]any{"name": "Hook", "url": "https://example.test/h", "kinds": []string{"library"}}
	with := func(k string, v any) map[string]any {
		in := map[string]any{}
		for key, val := range ok {
			in[key] = val
		}
		in[k] = v
		return in
	}
	e.expect(400, "POST", "/webhooks", e.admin.token, with("kinds", []string{"library", "nonsense"}), nil)
	e.expect(400, "POST", "/webhooks", e.admin.token, with("kinds", []string{"session"}), nil)
	e.expect(400, "POST", "/webhooks", e.admin.token, with("kinds", []string{"library", "library"}), nil)
	for _, u := range []string{"ftp://example.test/h", "example.test/h", "https://", "javascript:alert(1)", "http://a b", "",
		"https://user:pw@example.test/h", "https://example.test/h#f"} {
		e.expect(400, "POST", "/webhooks", e.admin.token, with("url", u), nil)
	}
	e.expect(400, "POST", "/webhooks", e.admin.token, with("name", " "), nil)
	e.expect(201, "POST", "/webhooks", e.admin.token, with("url", "http://127.0.0.1:9/h"), nil)
	e.expect(201, "POST", "/webhooks", e.admin.token, with("url", "http://127.0.0.1:9/h?token=t"), nil)
	e.expect(201, "POST", "/webhooks", e.admin.token, with("kinds", []string{}), nil)
	var one api.WebhookSecret
	e.expect(201, "POST", "/webhooks", e.admin.token, ok, &one)
	e.expect(400, "PUT", "/webhooks/"+itoa(one.Webhook.Id), e.admin.token, with("url", "ftp://x"), nil)
	e.expect(400, "PUT", "/webhooks/"+itoa(one.Webhook.Id), e.admin.token, with("kinds", []string{"nonsense"}), nil)
	var page api.WebhookPage
	e.expect(200, "GET", "/webhooks?limit=2", e.admin.token, nil, &page)
	if len(page.Items) != 2 || page.NextOffset == nil || *page.NextOffset != 2 {
		t.Fatalf("%+v", page)
	}
}

func TestTestWebhookReportsTheReceiversAnswer(t *testing.T) {
	e := newEnv(t)
	create := func(url string) uid.ID {
		var m api.WebhookSecret
		e.expect(201, "POST", "/webhooks", e.admin.token, map[string]any{"name": "H", "url": url, "kinds": []string{}}, &m)
		return m.Webhook.Id
	}
	teapot, ch := receiver(t, 418)
	var res api.WebhookTestResult
	e.expect(200, "POST", "/webhooks/"+itoa(create(teapot.URL))+"/test", e.admin.token, nil, &res)
	d := take(t, ch)
	if res.Status != 418 || res.Error == nil || !strings.Contains(string(d.body), `"test":true`) || strings.Contains(string(d.body), `"event"`) {
		t.Fatalf("%+v %s", res, d.body)
	}
	fine, _ := receiver(t, 204)
	res = api.WebhookTestResult{}
	e.expect(200, "POST", "/webhooks/"+itoa(create(fine.URL))+"/test", e.admin.token, nil, &res)
	if res.Status != 204 || res.Error != nil {
		t.Fatalf("%+v", res)
	}
	gone, _ := receiver(t, 200)
	url := gone.URL
	gone.Close()
	res = api.WebhookTestResult{}
	e.expect(200, "POST", "/webhooks/"+itoa(create(url))+"/test", e.admin.token, nil, &res)
	if res.Status != 0 || res.Error == nil || *res.Error == "" {
		t.Fatalf("%+v", res)
	}
	e.expect(404, "POST", "/webhooks/"+itoa(uid.New())+"/test", e.admin.token, nil, nil)
	e.expect(403, "POST", "/webhooks/"+itoa(uid.New())+"/test", e.plain.token, nil, nil)
}

// What a webhook receives of an event is what /events answers for it, with
// every field of live.Event filled: a field added to live.Event that the
// delivered event lacks fails here until it is carried.
func TestWebhookEventMatchesTheEventsEndpoint(t *testing.T) {
	e := newEnv(t)
	e.deliveries(t)
	s, ch := receiver(t, 200)
	e.expect(201, "POST", "/webhooks", e.admin.token, map[string]any{"name": "H", "url": s.URL, "kinds": []string{"watch_together", "library"}}, nil)
	var start api.EventPage
	e.expect(200, "GET", "/events", e.admin.token, nil, &start)

	item := e.movie(e.library("movies"), "Film")
	// Audience fields say who hears an event and are not part of it.
	audience := map[string]bool{"HouseholdID": true, "AccountIDs": true, "MemberIDs": true}
	full := live.Event{Kind: live.WatchTogether}
	v := reflect.ValueOf(&full).Elem()
	filled := 0
	for i := range v.NumField() {
		f, name := v.Field(i), v.Type().Field(i).Name
		switch {
		case audience[name]:
		case name == "Kind":
			filled++
		case f.Type() == reflect.TypeFor[string]():
			f.SetString("changed")
			filled++
		case f.Type() == reflect.TypeFor[*uid.ID]():
			id := uid.New()
			if name == "ItemID" {
				id = item
			}
			f.Set(reflect.ValueOf(&id))
			filled++
		default:
			t.Fatalf("live.Event.%s is a %s: say here whether it is audience or part of the event", name, f.Type())
		}
	}
	e.svc.Events.Publish(full)
	var page api.EventPage
	e.expect(200, "GET", "/events?kinds=library&after="+start.Cursor, e.admin.token, nil, &page)
	if len(page.Events) != 1 {
		t.Fatalf("%+v", page)
	}
	body := take(t, ch).body
	var d api.WebhookDelivery
	must(t, json.Unmarshal(body, &d))
	var fields struct{ Event map[string]any }
	must(t, json.Unmarshal(body, &fields))
	if d.Event == nil || !reflect.DeepEqual(*d.Event, page.Events[0]) || d.Test != nil && *d.Test || d.Id == "" || d.SentAt.IsZero() {
		t.Fatalf("delivered %+v, /events %+v", d, page.Events[0])
	}
	if len(fields.Event) != filled {
		t.Fatalf("delivered %d event fields of the %d live.Event has: %s", len(fields.Event), filled, body)
	}
}
