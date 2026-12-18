package webhook

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/live"
	"github.com/rabbitears-media/server/server/internal/logstore"
	"github.com/rabbitears-media/server/server/internal/uid"
)

// queueSize is how many deliveries wait per webhook; past it, events are
// dropped.
const queueSize = 256

// retryDelays are the waits before each retry of a failed delivery.
var retryDelays = []time.Duration{5 * time.Second, 30 * time.Second}

// Errors recorded when no attempt was made.
const (
	errQueueFull = "queue full"
	errMissed    = "events missed"
)

// Sign is the X-Rabbit-Ears-Signature header value for body sent at t.
func Sign(secret string, t time.Time, body []byte) string {
	ts := strconv.FormatInt(t.Unix(), 10)
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(ts + "."))
	m.Write(body)
	return "t=" + ts + ",v1=" + hex.EncodeToString(m.Sum(nil))
}

// event is the spec's Event; this package cannot import httpapi's.
type event struct {
	Kind            string  `json:"kind"`
	Change          string  `json:"change,omitempty"`
	ItemID          *uid.ID `json:"itemId,omitempty"`
	SessionID       *uid.ID `json:"sessionId,omitempty"`
	DeviceID        *uid.ID `json:"deviceId,omitempty"`
	StationID       *uid.ID `json:"stationId,omitempty"`
	PlaylistID      *uid.ID `json:"playlistId,omitempty"`
	CollectionID    *uid.ID `json:"collectionId,omitempty"`
	WatchTogetherID *uid.ID `json:"watchTogetherId,omitempty"`
	LibraryID       *uid.ID `json:"libraryId,omitempty"`
	RequestID       *uid.ID `json:"requestId,omitempty"`
}

// delivery is the spec's WebhookDelivery.
type delivery struct {
	ID     string    `json:"id"`
	SentAt time.Time `json:"sentAt"`
	Event  *event    `json:"event,omitempty"`
	Test   bool      `json:"test,omitempty"`
}

func newDelivery(id string, e *live.Event) []byte {
	d := delivery{ID: id, SentAt: time.Now().UTC().Truncate(time.Second)}
	if e == nil {
		d.Test = true
	} else {
		d.Event = &event{e.Kind, e.Change, e.ItemID, e.SessionID, e.DeviceID, e.StationID, e.PlaylistID, e.CollectionID, e.WatchTogetherID,
			e.LibraryID, e.RequestID}
	}
	body, _ := json.Marshal(d) // only strings, times and ids
	return body
}

// job is one delivery waiting its turn.
type job struct {
	id   string
	body []byte
}

// worker delivers to one webhook, one job at a time, so a slow receiver
// delays only itself. Its settings are replaced as the webhook changes.
type worker struct {
	mu     sync.Mutex
	hook   Webhook
	jobs   chan job
	cancel context.CancelFunc
}

func (w *worker) settings() Webhook {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.hook
}

// Dispatcher follows the hub and POSTs each event to every enabled webhook
// that wants its kind.
type Dispatcher struct {
	repo   *Repo
	hub    *live.Hub
	client *http.Client
	delays []time.Duration

	reloadMu sync.Mutex
	mu       sync.Mutex
	ctx      context.Context // nil until Run
	workers  map[uid.ID]*worker
	wg       sync.WaitGroup
	// cursor is the place in the hub the next event is read from. It starts
	// where the dispatcher is made, so events before Run are delivered.
	cursor string
}

// NewDispatcher returns a dispatcher that follows hub from now on. It sends
// with a copy of client that follows no redirect, so a 3xx is a failed
// delivery.
func NewDispatcher(repo *Repo, hub *live.Hub, client *http.Client) *Dispatcher {
	c := *client
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &Dispatcher{repo: repo, hub: hub, client: &c, delays: retryDelays, workers: map[uid.ID]*worker{}, cursor: hub.Cursor()}
}

// Run delivers until ctx ends, then waits for its workers to stop.
func (d *Dispatcher) Run(ctx context.Context) {
	d.mu.Lock()
	d.ctx = ctx
	d.mu.Unlock()
	d.Reload()
	defer func() {
		d.mu.Lock()
		d.ctx = nil
		d.workers = map[uid.ID]*worker{}
		d.mu.Unlock()
		d.wg.Wait()
	}()
	for ctx.Err() == nil {
		events, next, wait, ok := d.hub.Since(d.cursor)
		if !ok {
			d.recordAll(errMissed)
		}
		for i := range events {
			d.dispatch(cursorAfter(next, len(events)-1-i), &events[i])
		}
		d.cursor = next
		select {
		case <-wait:
		case <-ctx.Done():
		}
	}
}

// cursorAfter is the hub cursor `behind` events before next, the one that
// names the place after an event.
func cursorAfter(next string, behind int) string {
	i := strings.LastIndexByte(next, '.')
	seq, _ := strconv.ParseInt(next[i+1:], 10, 64)
	return next[:i+1] + strconv.FormatInt(seq-int64(behind), 10)
}

func (d *Dispatcher) log(err error) {
	if err != nil && !errors.Is(err, db.ErrNotFound) {
		logstore.Log("webhook").Error("Webhook state not kept", "err", err)
	}
}

// ids returns the ids of the webhooks that have a worker.
func (d *Dispatcher) ids() []uid.ID {
	d.mu.Lock()
	defer d.mu.Unlock()
	return slices.Collect(maps.Keys(d.workers))
}

func (d *Dispatcher) recordAll(text string) {
	for _, id := range d.ids() {
		d.log(d.repo.RecordError(id, text))
	}
}

func (d *Dispatcher) dispatch(id string, e *live.Event) {
	body := newDelivery(id, e)
	var full []uid.ID
	d.mu.Lock()
	for hookID, w := range d.workers {
		if !slices.Contains(w.settings().Kinds, e.Kind) {
			continue
		}
		select {
		case w.jobs <- job{id, body}:
		default:
			full = append(full, hookID)
		}
	}
	d.mu.Unlock()
	for _, hookID := range full {
		d.log(d.repo.RecordError(hookID, errQueueFull))
	}
}

// Reload brings the workers in line with the enabled webhooks. Call it
// after any webhook changes.
func (d *Dispatcher) Reload() {
	// Read and apply together, or a slower Reload could apply an older read.
	d.reloadMu.Lock()
	defer d.reloadMu.Unlock()
	hooks, err := d.repo.Enabled()
	if err != nil {
		d.log(err)
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.ctx == nil {
		return
	}
	wanted := map[uid.ID]bool{}
	for _, h := range hooks {
		wanted[h.ID] = true
		if w := d.workers[h.ID]; w != nil {
			w.mu.Lock()
			w.hook = *h
			w.mu.Unlock()
			continue
		}
		ctx, cancel := context.WithCancel(d.ctx)
		w := &worker{hook: *h, jobs: make(chan job, queueSize), cancel: cancel}
		d.workers[h.ID] = w
		d.wg.Add(1)
		go func() { defer d.wg.Done(); d.work(ctx, h.ID, w) }()
	}
	for id, w := range d.workers {
		if !wanted[id] {
			w.cancel()
			delete(d.workers, id)
		}
	}
}

func (d *Dispatcher) work(ctx context.Context, id uid.ID, w *worker) {
	for {
		select {
		case j := <-w.jobs:
			d.deliver(ctx, id, w, j)
		case <-ctx.Done():
			return
		}
	}
}

// deliver tries a job, then retries after each delay, recording every
// attempt.
func (d *Dispatcher) deliver(ctx context.Context, id uid.ID, w *worker, j job) {
	for attempt := 0; ; attempt++ {
		status, err := d.post(ctx, w.settings(), j.id, j.body)
		if ctx.Err() != nil {
			return
		}
		d.log(d.repo.Record(id, time.Now(), status, errText(err)))
		if err == nil || attempt >= len(d.delays) {
			return
		}
		select {
		case <-time.After(d.delays[attempt]):
		case <-ctx.Done():
			return
		}
	}
}

// errText is why an attempt failed, "" when it did not.
func errText(err error) string {
	if err != nil {
		return err.Error()
	}
	return ""
}

// post makes one attempt: its status, 0 when nothing answered, and an
// error unless the answer was 2xx.
func (d *Dispatcher) post(ctx context.Context, h Webhook, id string, body []byte) (int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, h.URL, bytes.NewReader(body))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Rabbit-Ears-Delivery", id)
	req.Header.Set("X-Rabbit-Ears-Signature", Sign(h.Secret, time.Now(), body))
	res, err := d.client.Do(req)
	if err != nil {
		return 0, err
	}
	defer func() { _ = res.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 1<<16))
	if res.StatusCode/100 != 2 {
		return res.StatusCode, fmt.Errorf("answered %d", res.StatusCode)
	}
	return res.StatusCode, nil
}

// Test sends h one test delivery, without retrying, and records it. The
// error is why it was not delivered; the status is 0 when nothing answered.
func (d *Dispatcher) Test(ctx context.Context, h *Webhook) (int, error) {
	id := uid.New().String()
	body := newDelivery(id, nil)
	status, err := d.post(ctx, *h, id, body)
	d.log(d.repo.Record(h.ID, time.Now(), status, errText(err)))
	return status, err
}
