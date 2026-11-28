package task

import (
	"sync"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// paceWindow is how far back the rate behind an estimate reaches: work done
// before it, such as files passed over in a burst at the start, no longer
// counts, and there is no estimate until a run has reported for this long.
const paceWindow = 2 * time.Minute

// longestLeft bounds an estimate; beyond it the rate is too low to go on.
const longestLeft = 30 * 24 * time.Hour

type mark struct {
	at       time.Time
	progress float64
}

// Pace follows one run's progress, 0 to 1, to estimate the time it has left
// at its recent rate. The zero Pace is ready; it is not safe for concurrent
// use.
type Pace struct{ marks []mark }

// Add records the progress reported at at. Only the latest mark at least
// paceWindow before at, and those after it, are kept.
func (p *Pace) Add(at time.Time, progress float64) {
	p.marks = append(p.marks, mark{at, progress})
	for len(p.marks) > 1 && !p.marks[1].at.After(at.Add(-paceWindow)) {
		p.marks = p.marks[1:]
	}
}

// Left estimates the time from now until progress reaches 1 at the rate it
// rose over the window, counting the time since the last report as time
// without progress, so a stall lengthens it. It reports false while the
// window spans less than paceWindow, when progress did not rise over it, and
// beyond longestLeft.
func (p *Pace) Left(now time.Time) (time.Duration, bool) {
	if len(p.marks) == 0 {
		return 0, false
	}
	from, last := p.marks[0], p.marks[len(p.marks)-1]
	span := now.Sub(from.at)
	if span < paceWindow || last.progress <= from.progress || last.progress >= 1 {
		return 0, false
	}
	left := time.Duration(float64(span) * (1 - last.progress) / (last.progress - from.progress))
	return left, left <= longestLeft
}

// Paces keeps the Pace of each running run, shared by the runner that reports
// progress and the API that serves estimates. The zero Paces is ready.
type Paces struct {
	mu sync.Mutex
	m  map[uid.ID]*Pace
}

// Add records a run's progress reported at at.
func (s *Paces) Add(run uid.ID, at time.Time, progress float64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.m == nil {
		s.m = map[uid.ID]*Pace{}
	}
	if s.m[run] == nil {
		s.m[run] = &Pace{}
	}
	s.m[run].Add(at, progress)
}

// Left is the run's estimate (see Pace.Left); false for a run not followed.
func (s *Paces) Left(run uid.ID, now time.Time) (time.Duration, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if p := s.m[run]; p != nil {
		return p.Left(now)
	}
	return 0, false
}

// Done forgets a finished run.
func (s *Paces) Done(run uid.ID) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.m, run)
}
