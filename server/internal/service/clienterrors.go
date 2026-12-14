package service

import (
	"cmp"
	"slices"
	"sync"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/device"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// A device reports at most ClientErrorsPerHour entries within
// ClientErrorWindow, each sent counting, a repeat too.
const (
	ClientErrorsPerHour = 100
	ClientErrorWindow   = time.Hour
)

// The most characters of each reported text stored; the rest is cut.
const (
	clientMessageLimit    = 1000
	clientContextLimit    = 100
	clientDetailLimit     = 4000
	clientAppVersionLimit = 64
	clientOSVersionLimit  = 256
)

// ClientError is one error a client app reported, as it sent it.
type ClientError struct {
	// ID is zero when the client chose none.
	ID                       uid.ID
	At                       time.Time
	Message, Context, Detail string
	// Level is logstore.Troubleshooting for a report a person sent, else
	// empty for an error.
	Level string
}

// ClientErrorService stores the errors client apps report into the server's
// log, beside its own entries.
type ClientErrorService struct {
	repo *logstore.Repo
	// Now is the clock for the reporting limit and for an at ahead of it;
	// tests replace it.
	Now func() time.Time
	// mu guards sent, by device the entries within ClientErrorWindow,
	// oldest first. In memory: a restart clears it.
	mu   sync.Mutex
	sent map[uid.ID][]time.Time
}

// NewClientErrorService returns a ClientErrorService over repo.
func NewClientErrorService(repo *logstore.Repo) *ClientErrorService {
	return &ClientErrorService{repo: repo, Now: time.Now, sent: map[uid.ID][]time.Time{}}
}

// limit counts n entries from a device, or refuses them all with
// *RateLimitedError.
func (s *ClientErrorService) limit(id uid.ID, n int, now time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	ts := slices.DeleteFunc(s.sent[id], func(t time.Time) bool { return now.Sub(t) >= ClientErrorWindow })
	if over := len(ts) + n - ClientErrorsPerHour; over > 0 {
		s.sent[id] = ts
		// A batch holds fewer entries than the limit, so the over oldest
		// counted are there, and n fit once they have left the window.
		return &RateLimitedError{ts[over-1].Add(ClientErrorWindow).Sub(now)}
	}
	for range n {
		ts = append(ts, now)
	}
	s.sent[id] = ts
	return nil
}

// Report stores es as reported from d acting as profile, by an app of
// version app on os; an entry whose id is stored already is skipped, and
// one without an id is given a new one.
func (s *ClientErrorService) Report(d *device.Device, profile uid.ID, app, os string, es []ClientError) error {
	now := db.Instant(s.Now())
	if err := s.limit(d.ID, len(es), now); err != nil {
		return err
	}
	app, os = logstore.Untrusted(app, false, clientAppVersionLimit), logstore.Untrusted(os, false, clientOSVersionLimit)
	for _, x := range es {
		at := x.At.UTC()
		if at.After(now) {
			at = now
		}
		if x.ID.IsZero() {
			x.ID = uid.New()
		}
		err := s.repo.InsertClient(&logstore.Entry{ID: x.ID, At: at, Level: cmp.Or(x.Level, "error"), Source: logstore.ClientSource,
			Message: logstore.Untrusted(x.Message, false, clientMessageLimit), Client: &logstore.Client{Platform: d.Platform,
				AppVersion: app, OSVersion: os, Context: logstore.Untrusted(x.Context, false, clientContextLimit),
				Detail: logstore.Untrusted(x.Detail, true, clientDetailLimit), DeviceID: &d.ID, ProfileID: &profile}})
		if err != nil {
			return err
		}
	}
	return nil
}
