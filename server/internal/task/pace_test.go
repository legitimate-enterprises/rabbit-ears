package task_test

import (
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/task"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

var t0 = time.Date(2026, 11, 28, 20, 0, 0, 0, time.UTC)

func at(s float64) time.Time { return t0.Add(time.Duration(s * float64(time.Second))) }

func near(t *testing.T, got time.Duration, ok bool, want time.Duration) {
	t.Helper()
	if !ok || got < want-time.Second || got > want+time.Second {
		t.Fatalf("left %v %v, want %v", got, ok, want)
	}
}

func none(t *testing.T, got time.Duration, ok bool) {
	t.Helper()
	if ok {
		t.Fatalf("left %v, want none", got)
	}
}

// A steady task: 1% every 6 s is 1% a 6 s, so 60% left is 6 min.
func TestPaceSteady(t *testing.T) {
	var p task.Pace
	for i := 0; i <= 40; i++ {
		p.Add(at(float64(6*i)), float64(i)/100)
	}
	left, ok := p.Left(at(240))
	near(t, left, ok, 6*time.Minute)
}

// Nothing is shown before the rate spans two minutes of work.
func TestPaceJustStarted(t *testing.T) {
	var p task.Pace
	left, ok := p.Left(t0)
	none(t, left, ok)
	p.Add(t0, 0)
	for i := 1; i <= 19; i++ {
		p.Add(at(float64(6*i)), float64(i)/100)
	}
	left, ok = p.Left(at(114))
	none(t, left, ok)
	p.Add(at(120), 0.2)
	left, ok = p.Left(at(120))
	near(t, left, ok, 8*time.Minute)
}

// A run that skips 40% in its first two seconds and then does 1% a minute
// is estimated at the slow rate once the burst is two minutes behind it.
func TestPaceBursty(t *testing.T) {
	var p task.Pace
	p.Add(t0, 0)
	for i := 1; i <= 20; i++ {
		p.Add(at(float64(i)/10), float64(i)/50) // 0.4 at 2 s
	}
	for m := 1; m <= 5; m++ {
		p.Add(at(2+60*float64(m)), 0.4+float64(m)/100)
	}
	// 0.45 at 302 s; the window reaches back to the mark at 182 s (0.43).
	left, ok := p.Left(at(302))
	near(t, left, ok, 55*time.Minute)
}

// A stalled task's estimate grows with the time it makes no progress, and
// one that makes none in the window shows nothing.
func TestPaceStalled(t *testing.T) {
	var p task.Pace
	for i := 0; i <= 4; i++ {
		p.Add(at(float64(60*i)), float64(i)/10) // 0.4 at 4 min
	}
	// The rate is measured from the mark at 2 min (0.2): 0.2 in 2 min.
	left, ok := p.Left(at(240))
	near(t, left, ok, 6*time.Minute)
	left, ok = p.Left(at(360)) // 0.2 in 4 min
	near(t, left, ok, 12*time.Minute)
	p.Add(at(600), 0.4)
	left, ok = p.Left(at(600))
	none(t, left, ok)
}

// Done, or too slow to say, shows nothing.
func TestPaceBounds(t *testing.T) {
	var done task.Pace
	done.Add(t0, 0)
	done.Add(at(300), 1)
	left, ok := done.Left(at(300))
	none(t, left, ok)
	var slow task.Pace
	slow.Add(t0, 0)
	slow.Add(at(300), 0.0001) // 5 min for 0.01%: about 35 days
	left, ok = slow.Left(at(300))
	none(t, left, ok)
	var back task.Pace // progress that fell, as a conversion started over does
	back.Add(t0, 0.5)
	back.Add(at(300), 0.1)
	left, ok = back.Left(at(300))
	none(t, left, ok)
}

func TestPacesFollowEachRunUntilDone(t *testing.T) {
	var ps task.Paces
	a, b := uid.N(1), uid.N(2)
	ps.Add(a, t0, 0)
	ps.Add(a, at(300), 0.5)
	ps.Add(b, t0, 0)
	near2 := func(id uid.ID, want time.Duration) {
		t.Helper()
		left, ok := ps.Left(id, at(300))
		near(t, left, ok, want)
	}
	near2(a, 5*time.Minute)
	if left, ok := ps.Left(b, at(300)); ok {
		t.Fatalf("no progress: %v", left)
	}
	ps.Done(a)
	if left, ok := ps.Left(a, at(300)); ok {
		t.Fatalf("finished run: %v", left)
	}
}
