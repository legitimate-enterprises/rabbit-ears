package transcode

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

type encoder struct {
	key, dir string
	ts       bool // MPEG-TS segments, which have no init segment
	start    int
	begun    time.Time // to the second, as some filesystems keep times
	cmd      *exec.Cmd
	done     chan struct{}
	err      error
	killed   atomic.Bool // stopped on purpose, so its exit is not a failure
	stderr   *bytes.Buffer
	mu       sync.Mutex
	newest   int       // newest segment requested
	ahead    int       // segments written past newest before the run pauses
	reach    int       // Config.Reach
	head     int       // segment of the player's reported playhead
	heard    time.Time // when head was reported; zero for never
	ready    int       // segments from start up to here are known on disk
	trimmed  int       // segments below this are deleted
	paused   bool
	asked    time.Time // when a segment was last requested
	// Joining keyframe files into segments, when the run has bounds.
	bounds []Bound
	gops   int      // next keyframe file to join
	seg    int      // segment being joined
	part   *os.File // that segment so far
	scale  uint32   // video timescale, from the init segment
	shift  float64  // seconds the TS muxer added to the source's timeline
	failed error    // a segment could not be written; the run stops on it
}

// pace pauses the encoder once it leads the player and resumes it when the
// player catches up. Paused for Idle, it stops.
func (m *Manager) pace(sessionID uid.ID, e *encoder) {
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-e.done:
			return
		case <-tick.C:
			e.assemble()
			e.mu.Lock()
			ahead := e.leadsLocked()
			if ahead != e.paused {
				sig := syscall.SIGCONT
				if ahead {
					sig = syscall.SIGSTOP
				}
				if e.cmd.Process.Signal(sig) == nil {
					e.paused = ahead
				}
			}
			idle := e.idleLocked(m.cfg.Idle)
			e.mu.Unlock()
			if idle {
				m.sleep(sessionID, e)
			}
		}
	}
}

// leadsLocked reports a run that has written more than ahead segments past
// the player's fresh playhead and Reach past the newest request, so a player
// fetching beyond its reports never waits; without a fresh playhead, more
// than ahead past the newest request.
func (e *encoder) leadsLocked() bool {
	limit := e.newest + e.ahead
	if e.freshLocked() {
		limit = max(e.newest+e.reach, e.head+e.ahead)
	}
	return e.nextLocked()-1 > limit
}

func (e *encoder) freshLocked() bool {
	return !e.heard.IsZero() && time.Since(e.heard) < headStale
}

// Playhead records where the session's player reports it is, positionMs on
// the file's timeline, for its current encoder.
//
// shortcut: an encoder started for a seek or rung switch paces from its
// newest request until the next report, up to ten seconds; carry the
// playhead over in start if that burst of read-ahead shows on disk.
func (m *Manager) Playhead(sessionID uid.ID, positionMs int64) {
	m.mu.Lock()
	e := m.encoders[sessionID]
	m.mu.Unlock()
	if e == nil {
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.head, e.heard = SegmentAt(e.bounds, positionMs), time.Now()
}

func (e *encoder) idleLocked(after time.Duration) bool {
	return e.paused && time.Since(e.asked) >= after
}

// sleep stops a session's idle encoder, keeping its segments and its place
// among the encoders so the session's next request starts one, and frees
// its slot: a paused ffmpeg still holds its hardware encoder session.
func (m *Manager) sleep(sessionID uid.ID, e *encoder) {
	defer m.lock(sessionID)()
	m.mu.Lock()
	current := m.encoders[sessionID] == e
	m.mu.Unlock()
	e.mu.Lock()
	idle := e.idleLocked(m.cfg.Idle)
	e.mu.Unlock()
	if !current || !idle || e.exited() {
		return
	}
	m.kill(e)
	m.Release(sessionID)
	logstore.Log("transcode").With("session_id", sessionID).Info(fmt.Sprintf("Encoder stopped after %s paused", m.cfg.Idle))
}

// assemble joins the keyframe files written so far into whole segments:
// segment k holds every fragment from bounds k up to bounds k+1.
func (e *encoder) assemble() {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.publishInitLocked()
	if e.bounds != nil {
		e.joinLocked()
	}
}

// publishInitLocked makes the run's init segment InitName once its first
// media file shows it is complete, unless an earlier run's is there: players
// may be reading that one, and every run's init describes the same tracks.
func (e *encoder) publishInitLocked() {
	dst := filepath.Join(e.dir, InitName)
	if e.ts || exists(dst) {
		return
	}
	first := SegmentName(e.start)
	if e.bounds != nil {
		first = gopName(0, false)
	}
	if _, err := os.Stat(filepath.Join(e.dir, first)); err == nil {
		_ = os.Rename(filepath.Join(e.dir, runInit), dst)
	}
}

// finish joins what the run left; a clean exit publishes the last segment,
// any other drops it as partial.
func (e *encoder) finish(clean bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.publishInitLocked()
	if e.bounds == nil {
		// A dying ffmpeg closes the segment it was writing, short, under
		// the segment's own name; a killed one closes nothing.
		if n := e.nextLocked(); !clean && !e.killed.Load() && n > e.start {
			_ = os.Remove(filepath.Join(e.dir, segmentName(n-1, e.ts)))
			e.ready = n - 1
		}
		return
	}
	e.joinLocked()
	if clean && e.failed == nil {
		if err := e.flush(); err != nil {
			e.failLocked(err)
		}
	} else if e.part != nil {
		_ = e.part.Close()
		_ = os.Remove(e.part.Name())
		e.part = nil
	}
}

// exit ends the run that exited with err: it joins what the run left and
// closes done.
func (e *encoder) exit(err error) {
	e.finish(err == nil)
	e.mu.Lock()
	if e.failed != nil {
		err = e.failed
	}
	e.mu.Unlock()
	e.err = err
	close(e.done)
}

// failLocked stops the run on a segment it could not write: joining on
// would publish what follows a hole the player waits on.
func (e *encoder) failLocked(err error) {
	if e.failed != nil {
		return
	}
	e.failed = fmt.Errorf("segment %d could not be written: %w", e.seg, err)
	logstore.Log("transcode").Error(fmt.Sprintf("Segment %d could not be published", e.seg), "err", err)
	if e.cmd != nil && e.cmd.Process != nil {
		_ = e.cmd.Process.Kill()
	}
}

func (e *encoder) joinLocked() {
	for e.failed == nil {
		p := filepath.Join(e.dir, gopName(e.gops, e.ts))
		b, err := os.ReadFile(p) //nolint:gosec // the encoder's own output
		if err != nil {
			return
		}
		at, ok := e.gopStart(b)
		if !ok {
			return
		}
		// A container storing only presentation times, such as Matroska,
		// has its decode times guessed, which puts a keyframe file a few
		// frames either side of its bound.
		for e.seg+1 < len(e.bounds) && at >= e.bounds[e.seg+1].At-boundSlack {
			if err := e.flush(); err != nil {
				e.failLocked(err)
				return
			}
		}
		if e.part == nil {
			if e.part, err = os.CreateTemp(e.dir, ".seg-*"); err != nil {
				e.failLocked(err)
				return
			}
		}
		if !e.ts {
			b = fragments(b)
		}
		if _, err := e.part.Write(b); err != nil {
			e.failLocked(err)
			return
		}
		_ = os.Remove(p)
		e.gops++
	}
}

// boundSlack is how far before its bound a keyframe file may decode and
// still start the bound's segment.
const boundSlack = 0.25

// gopStart is where a keyframe file starts on the source's timeline, in
// seconds.
func (e *encoder) gopStart(b []byte) (float64, bool) {
	if e.ts {
		pts, ok := firstPTS(b)
		if !ok {
			return 0, false
		}
		at := float64(pts) / 90000
		// A run's first keyframe file starts on its bound, which measures
		// the muxer's shift for the rest of the run.
		if e.gops == 0 {
			e.shift = at - e.bounds[e.start].At
		}
		return at - e.shift, true
	}
	if e.scale == 0 {
		init, err := os.ReadFile(filepath.Join(e.dir, InitName)) //nolint:gosec // the encoder's own output
		if err != nil {
			return 0, false
		}
		if e.scale = timescale(init); e.scale == 0 {
			return 0, false
		}
	}
	dt, ok := decodeTime(b)
	return float64(dt)/float64(e.scale) - lead, ok
}

// flush publishes the segment being joined and moves to the next.
func (e *encoder) flush() error {
	var err error
	if e.part != nil {
		name := e.part.Name()
		if err = e.part.Close(); err == nil {
			err = os.Rename(name, filepath.Join(e.dir, segmentName(e.seg, e.ts)))
		}
		e.part = nil
		if err != nil {
			return err
		}
	}
	e.seg++
	return nil
}

// keepBehind is how many segments, a few minutes of video, stay on disk
// behind the playhead; the cache cap prunes only idle sessions.
const keepBehind = 30

// headStale is how old a reported playhead may be and still pace the run:
// three intervals of the players' ten-second telemetry.
const headStale = 30 * time.Second

// request records n as the newest request, under the read-ahead in force
// now, and deletes the stream's segments more than keepBehind before the
// playhead, whichever run wrote them. Without a fresh report the playhead
// may be held segments before n; a report ahead of n, as after a seek back,
// yields to n.
func (e *encoder) request(n, ahead, held int) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.newest, e.ahead, e.asked = n, ahead, time.Now()
	head := n - held
	if e.freshLocked() {
		head = min(n, e.head)
	}
	for ; e.trimmed < head-keepBehind; e.trimmed++ {
		_ = os.Remove(filepath.Join(e.dir, segmentName(e.trimmed, e.ts)))
	}
	e.ready = max(e.ready, e.trimmed)
}

func (e *encoder) next() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.nextLocked()
}

// nextLocked is the first segment from start this run has not written; an
// earlier run's segments ahead do not count, or the encoder would be paused
// behind them and asked for what lies past them. Published segments stay
// until trimmed, so the search resumes where the last one stopped.
func (e *encoder) nextLocked() int {
	n := max(e.start, e.ready)
	for {
		info, err := os.Stat(filepath.Join(e.dir, segmentName(n, e.ts)))
		if err != nil || info.ModTime().Before(e.begun) {
			break
		}
		n++
	}
	e.ready = n
	return n
}

func (e *encoder) exited() bool {
	select {
	case <-e.done:
		return true
	default:
		return false
	}
}
