package webhook

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rabbitears-media/server/server/internal/db/dbtest"
	"github.com/rabbitears-media/server/server/internal/live"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// got is one request a receiver saw.
type got struct {
	header http.Header
	body   []byte
}

// receiver answers each request with status(n), n counting from 1, and
// reports each to the channel.
func receiver(t *testing.T, status func(n int) int) (*httptest.Server, chan got) {
	t.Helper()
	ch := make(chan got, 1024)
	var n atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		ch <- got{r.Header.Clone(), b}
		w.WriteHeader(status(int(n.Add(1))))
	}))
	t.Cleanup(s.Close)
	return s, ch
}

func ok(int) int { return 200 }

type rig struct {
	repo *Repo
	hub  *live.Hub
	d    *Dispatcher
}

func newRig(t *testing.T, hubSize int) *rig {
	t.Helper()
	d := dbtest.Open(t)
	hub := live.NewHub(hubSize)
	repo := New(d)
	disp := NewDispatcher(repo, hub, &http.Client{Timeout: 5 * time.Second})
	disp.delays = []time.Duration{5 * time.Millisecond, 5 * time.Millisecond}
	return &rig{repo, hub, disp}
}

func (r *rig) add(t *testing.T, url string, kinds ...string) *Webhook {
	t.Helper()
	w := &Webhook{Name: "H", URL: url, Secret: "whsec_test", Enabled: true, Kinds: kinds}
	if err := r.repo.Create(w); err != nil {
		t.Fatal(err)
	}
	return w
}

// run starts the dispatcher and stops it with the test.
func (r *rig) run(t *testing.T) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { r.d.Run(ctx); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	// Workers exist once Run has reloaded.
	deadline := time.Now().Add(2 * time.Second)
	for {
		r.d.mu.Lock()
		n := len(r.d.workers)
		r.d.mu.Unlock()
		if n > 0 || time.Now().After(deadline) {
			return
		}
		time.Sleep(time.Millisecond)
	}
}

func next(t *testing.T, ch chan got, within time.Duration) got {
	t.Helper()
	select {
	case g := <-ch:
		return g
	case <-time.After(within):
		t.Fatal("nothing delivered")
		return got{}
	}
}

func eventually(t *testing.T, what string, f func() bool) {
	t.Helper()
	for end := time.Now().Add(3 * time.Second); time.Now().Before(end); time.Sleep(2 * time.Millisecond) {
		if f() {
			return
		}
	}
	t.Fatal("never: " + what)
}

func TestSignMatchesTheDocumentedScheme(t *testing.T) {
	// HMAC-SHA256 of `1700000000.{"id":"x.1"}` under whsec_test, as
	// `openssl dgst -sha256 -hmac` computes it.
	got := Sign("whsec_test", time.Unix(1700000000, 0), []byte(`{"id":"x.1"}`))
	want := "t=1700000000,v1=1856715f32210fff5dceb5633749d7b3bc5c9fd8759ea44896529e9f54859bab"
	if got != want {
		t.Fatalf("%s", got)
	}
}

func TestDeliversOnlyWantedKinds(t *testing.T) {
	r := newRig(t, 16)
	a, aGot := receiver(t, ok)
	b, bGot := receiver(t, ok)
	r.add(t, a.URL, live.Library, live.Playlist)
	r.add(t, b.URL, live.Playlist)
	off := r.add(t, a.URL, live.Library)
	off.Enabled = false
	if err := r.repo.Update(off); err != nil {
		t.Fatal(err)
	}
	r.run(t)

	lib := uid.New()
	r.hub.Publish(live.Event{Kind: live.Library, Change: "scanned", LibraryID: &lib})
	r.hub.Publish(live.Event{Kind: live.Session, SessionID: &lib})
	pl := uid.New()
	r.hub.Publish(live.Event{Kind: live.Playlist, PlaylistID: &pl})
	cursor := r.hub.Cursor()

	first := next(t, aGot, 2*time.Second)
	second := next(t, aGot, 2*time.Second)
	only := next(t, bGot, 2*time.Second)
	var d1, d2 struct {
		ID     string          `json:"id"`
		SentAt time.Time       `json:"sentAt"`
		Event  json.RawMessage `json:"event"`
		Test   bool            `json:"test"`
	}
	if err := json.Unmarshal(first.body, &d1); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(second.body, &d2); err != nil {
		t.Fatal(err)
	}
	if string(d1.Event) != `{"kind":"library","change":"scanned","libraryId":"`+lib.String()+`"}` || d1.Test || time.Since(d1.SentAt) > time.Minute {
		t.Fatalf("%s", first.body)
	}
	if string(d2.Event) != `{"kind":"playlist","playlistId":"`+pl.String()+`"}` || d2.ID != cursor {
		t.Fatalf("id is the cursor after the event, want %s: %s", cursor, second.body)
	}
	if !strings.HasSuffix(d1.ID, ".1") || !strings.HasPrefix(d2.ID, strings.TrimSuffix(d1.ID, "1")) {
		t.Fatalf("ids %s %s", d1.ID, d2.ID)
	}
	if only.header.Get("X-Rabbit-Ears-Delivery") != d2.ID || only.header.Get("Content-Type") != "application/json" {
		t.Fatalf("%v", only.header)
	}
	sig := only.header.Get("X-Rabbit-Ears-Signature")
	secs, _, _ := strings.Cut(strings.TrimPrefix(sig, "t="), ",")
	n, _ := strconv.ParseInt(secs, 10, 64)
	if sig != Sign("whsec_test", time.Unix(n, 0), only.body) {
		t.Fatalf("signature %s does not match the body", sig)
	}
	select {
	case g := <-bGot:
		t.Fatalf("an unwanted event arrived: %s", g.body)
	case <-aGot:
		t.Fatal("a third delivery: the disabled webhook or an unwanted kind")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestRetriesThenRecordsFailure(t *testing.T) {
	r := newRig(t, 16)
	s, ch := receiver(t, func(int) int { return 500 })
	w := r.add(t, s.URL, live.Library)
	r.run(t)
	r.hub.Publish(live.Event{Kind: live.Library})
	for range 3 {
		next(t, ch, 2*time.Second)
	}
	eventually(t, "failure recorded", func() bool {
		g, _ := r.repo.Get(w.ID)
		return g.LastStatus != nil && *g.LastStatus == 500 && g.LastError != "" && g.LastAttemptAt != nil
	})
	select {
	case <-ch:
		t.Fatal("a fourth attempt")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestRetrySucceedsAndClearsTheError(t *testing.T) {
	r := newRig(t, 16)
	s, ch := receiver(t, func(n int) int {
		if n == 1 {
			return 503
		}
		return 204
	})
	w := r.add(t, s.URL, live.Library)
	r.run(t)
	r.hub.Publish(live.Event{Kind: live.Library})
	a, b := next(t, ch, 2*time.Second), next(t, ch, 2*time.Second)
	if string(a.body) != string(b.body) || a.header.Get("X-Rabbit-Ears-Delivery") != b.header.Get("X-Rabbit-Ears-Delivery") {
		t.Fatal("a retry is the same delivery")
	}
	eventually(t, "success recorded", func() bool {
		g, _ := r.repo.Get(w.ID)
		return g.LastStatus != nil && *g.LastStatus == 204 && g.LastError == ""
	})
}

func TestUnreachableReceiverRecordsStatusZero(t *testing.T) {
	r := newRig(t, 16)
	s, _ := receiver(t, ok)
	url := s.URL
	s.Close()
	w := r.add(t, url, live.Library)
	r.run(t)
	r.hub.Publish(live.Event{Kind: live.Library})
	eventually(t, "no answer recorded", func() bool {
		g, _ := r.repo.Get(w.ID)
		return g.LastStatus != nil && *g.LastStatus == 0 && g.LastError != ""
	})
}

func TestSlowReceiverDoesNotDelayOthers(t *testing.T) {
	r := newRig(t, 16)
	release := make(chan struct{})
	slow := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-release }))
	t.Cleanup(slow.Close)
	t.Cleanup(func() { close(release) })
	fast, ch := receiver(t, ok)
	r.add(t, slow.URL, live.Library)
	r.add(t, fast.URL, live.Library)
	r.run(t)
	start := time.Now()
	r.hub.Publish(live.Event{Kind: live.Library})
	next(t, ch, 200*time.Millisecond)
	if time.Since(start) > 200*time.Millisecond {
		t.Fatal("too slow")
	}
}

func TestMissedEventsAreRecorded(t *testing.T) {
	r := newRig(t, 2)
	s, ch := receiver(t, ok)
	w := r.add(t, s.URL, live.Library)
	off := r.add(t, s.URL, live.Library)
	off.Enabled = false
	if err := r.repo.Update(off); err != nil {
		t.Fatal(err)
	}
	for range 3 {
		r.hub.Publish(live.Event{Kind: live.Library})
	}
	r.run(t)
	eventually(t, "missed recorded", func() bool {
		g, _ := r.repo.Get(w.ID)
		return g.LastError == "events missed"
	})
	if g, _ := r.repo.Get(off.ID); g.LastError != "" {
		t.Fatalf("a disabled webhook was told: %q", g.LastError)
	}
	// It follows on from the hub's cursor afterwards.
	r.hub.Publish(live.Event{Kind: live.Library})
	next(t, ch, 2*time.Second)
}

func TestFullQueueDropsAndRecords(t *testing.T) {
	r := newRig(t, 2048)
	release := make(chan struct{})
	var n atomic.Int32
	slow := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { n.Add(1); <-release }))
	t.Cleanup(slow.Close)
	t.Cleanup(func() { close(release) })
	w := r.add(t, slow.URL, live.Library)
	r.run(t)
	for range queueSize + 10 {
		r.hub.Publish(live.Event{Kind: live.Library})
	}
	eventually(t, "queue full recorded", func() bool {
		g, _ := r.repo.Get(w.ID)
		return g.LastError == "queue full"
	})
}

func TestReloadFollowsWebhookChanges(t *testing.T) {
	r := newRig(t, 16)
	a, aGot := receiver(t, ok)
	b, bGot := receiver(t, ok)
	w := r.add(t, a.URL, live.Library)
	r.run(t)

	w.URL, w.Kinds = b.URL, []string{live.Playlist}
	if err := r.repo.Update(w); err != nil {
		t.Fatal(err)
	}
	r.d.Reload()
	r.hub.Publish(live.Event{Kind: live.Library})
	r.hub.Publish(live.Event{Kind: live.Playlist})
	next(t, bGot, 2*time.Second)
	if err := r.repo.SetSecret(w.ID, "whsec_new", nil); err != nil {
		t.Fatal(err)
	}
	r.d.Reload()
	r.hub.Publish(live.Event{Kind: live.Playlist})
	g := next(t, bGot, 2*time.Second)
	sig := g.header.Get("X-Rabbit-Ears-Signature")
	secs, _, _ := strings.Cut(strings.TrimPrefix(sig, "t="), ",")
	n, _ := strconv.ParseInt(secs, 10, 64)
	if sig != Sign("whsec_new", time.Unix(n, 0), g.body) || sig == Sign("whsec_test", time.Unix(n, 0), g.body) {
		t.Fatalf("not signed with the new secret: %s", sig)
	}

	if err := r.repo.Delete(w.ID); err != nil {
		t.Fatal(err)
	}
	r.d.Reload()
	r.hub.Publish(live.Event{Kind: live.Playlist})
	select {
	case <-aGot:
		t.Fatal("old URL called")
	case <-bGot:
		t.Fatal("a deleted webhook delivered")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestTestSendsOneAttemptWithoutAnEvent(t *testing.T) {
	r := newRig(t, 16)
	var mu sync.Mutex
	hits := 0
	var body []byte
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		mu.Lock()
		hits++
		body, _ = io.ReadAll(req.Body)
		mu.Unlock()
		w.WriteHeader(418)
	}))
	t.Cleanup(s.Close)
	w := r.add(t, s.URL, live.Library)
	status, err := r.d.Test(context.Background(), w)
	if status != 418 || err == nil {
		t.Fatalf("%d %v", status, err)
	}
	mu.Lock()
	defer mu.Unlock()
	if hits != 1 || !strings.Contains(string(body), `"test":true`) || strings.Contains(string(body), `"event"`) {
		t.Fatalf("%d attempts: %s", hits, body)
	}
	if g, _ := r.repo.Get(w.ID); g.LastStatus == nil || *g.LastStatus != 418 {
		t.Fatalf("%+v", g)
	}
}

func TestARedirectIsAFailedDelivery(t *testing.T) {
	r := newRig(t, 16)
	target, targetGot := receiver(t, ok)
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		http.Redirect(w, req, target.URL, http.StatusTemporaryRedirect)
	}))
	t.Cleanup(redirect.Close)
	w := r.add(t, redirect.URL, live.Library)
	r.run(t)
	r.hub.Publish(live.Event{Kind: live.Library})
	eventually(t, "redirect recorded as a failure", func() bool {
		g, _ := r.repo.Get(w.ID)
		return g.LastStatus != nil && *g.LastStatus == http.StatusTemporaryRedirect && g.LastError != ""
	})
	select {
	case g := <-targetGot:
		t.Fatalf("the redirect was followed: %s", g.body)
	case <-time.After(100 * time.Millisecond):
	}
}

// Reloads racing a delete must not leave a worker for the deleted webhook.
func TestConcurrentReloadsDoNotResurrectADeletedWebhook(t *testing.T) {
	r := newRig(t, 16)
	s, _ := receiver(t, ok)
	keep := r.add(t, s.URL, live.Library)
	r.run(t)
	for range 30 {
		w := r.add(t, s.URL, live.Library)
		var wg sync.WaitGroup
		for range 6 {
			wg.Go(r.d.Reload)
		}
		if err := r.repo.Delete(w.ID); err != nil {
			t.Fatal(err)
		}
		r.d.Reload()
		wg.Wait()
		r.d.mu.Lock()
		_, alive := r.d.workers[w.ID]
		n := len(r.d.workers)
		r.d.mu.Unlock()
		if alive || n != 1 {
			t.Fatalf("%d workers, deleted webhook's present: %v", n, alive)
		}
	}
	if _, err := r.repo.Get(keep.ID); err != nil {
		t.Fatal(err)
	}
}
