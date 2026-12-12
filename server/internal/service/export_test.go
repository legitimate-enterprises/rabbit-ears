package service

import (
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/download"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playback"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/session"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/station"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/task"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/transcode"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/watchstate"
)

// Waited is how many Watch togethers have a channel for their next change.
func (s *WatchTogetherService) Waited() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.changed)
}

// Converting makes id the conversion being made, as the worker does, and
// reports its progress at at.
func (s *DownloadService) Converting(id uid.ID, at time.Time, progress float64) {
	s.mu.Lock()
	if s.current == nil || *s.current != id {
		s.current, s.pace = &id, task.Pace{}
	}
	s.mu.Unlock()
	s.report(at, progress)
}

// Next is the conversion the worker makes next.
func (s *DownloadService) Next() (*download.Conversion, error) { return s.next() }

// Failed and Changed are what the playback service hands a session it
// found tuned in.
func (c *ChannelService) Failed(s *session.Session) error { return c.failed(s) }

// Listen adds a session to a source and reports that source's encoder
// session.
func (c *ChannelService) Listen(sessionID uid.ID, key string, convert bool) (uid.ID, error) {
	src, err := c.listen(sessionID, key, transcode.Stream{}, convert)
	if err != nil {
		return uid.ID{}, err
	}
	return src.stream.SessionID, nil
}

func (c *ChannelService) Changed(s *session.Session, snap playback.Snapshot, sel playback.Selection) (bool, error) {
	return c.changed(s, snap, sel)
}

// Occupy takes every password check until release is called.
func (s *AuthService) Occupy() (release func()) {
	for range PasswordChecks {
		s.checks <- struct{}{}
	}
	return func() {
		for range PasswordChecks {
			<-s.checks
		}
	}
}

// Tracked is how many sources and emails have failures kept.
func (s *AuthService) Tracked() int {
	s.failMu.Lock()
	defer s.failMu.Unlock()
	return len(s.failures)
}

// Headline is headline.
var Headline = headline

// ResumingEntry exposes HomeService.resumingEntry.
func (s *HomeService) ResumingEntry(v station.Viewer, w *watchstate.State) (HomeEntry, bool, error) {
	return s.resumingEntry(v, w)
}
