package scan

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/live"
	"github.com/rabbitears-media/server/server/internal/logstore"
	"github.com/rabbitears-media/server/server/internal/task"
	"github.com/rabbitears-media/server/server/internal/uid"
)

const (
	scanKindPrefix = "scan:"    // followed by the library ID
	MetadataKind   = "metadata" // kind of the Refresh metadata task, made due by every scan
	metadataName   = "Refresh metadata"
	metadataEvery  = time.Hour
	retryBatch     = 200
	PreviewsKind   = "previews" // kind of the Seek previews task, chapter thumbnails then seek previews, made due by every scan
	previewsName   = "Seek previews"
	LocalKind      = "local" // kind of the Local metadata task, made due by every scan
	localName      = "Local metadata"
	StationsKind   = "stations" // kind of the Schedule stations task
	stationsName   = "Schedule stations"
	// stationsEvery keeps a schedule written a day ahead at least 23 hours
	// ahead; Schedule stations runs at the top of each hour.
	stationsEvery = time.Hour
	PurgeKind     = "sync_purge" // kind of the Purge sync history task
	purgeName     = "Purge sync history"
	purgeEvery    = 24 * time.Hour

	// SmartKind is the kind of the hourly Smart lists task, which a
	// migration's triggers also make due by its kind on any change a rule
	// reads; the hour keeps rules that count days current.
	SmartKind = "smart"
	smartName = "Smart lists"

	DiscoverKind  = "discover" // kind of the Refresh discovery task
	discoverName  = "Refresh discovery"
	discoverEvery = 24 * time.Hour
)

// Runner owns the scan and metadata tasks: it keeps their rows in step with
// the libraries, runs those that are due and records each run.
type Runner struct {
	S        *Scanner
	Tasks    *task.Repo
	Watch    *Watcher      // optional; kept in step with the libraries on every tick
	Interval time.Duration // how often to look for due tasks
	// Paused, when it reports true, holds due runs (scheduled or from file
	// changes) until it reports false; requested runs still start.
	Paused func() bool
	// Stations, when set, is the hourly Schedule stations task: it writes
	// every station's schedule a day ahead and its rating, and reports what
	// it did.
	Stations func(context.Context) (string, error)
	// Purge, when set, is the daily Purge sync history task, and reports
	// what it purged.
	Purge func(context.Context) (string, error)
	// Smart, when set, is the hourly Smart lists task: it applies every
	// smart list's rules again and reports what changed.
	Smart func(context.Context) (string, error)
	// Discover, when set, is the daily Refresh discovery task, and reports
	// what it did.
	Discover func(context.Context) (string, error)
	// Requests, when set, runs after every library scan and Refresh
	// metadata run, to mark the requests the library now answers. Its
	// failure is logged and never fails the run.
	Requests func(context.Context) (string, error)
	// Events, when set, hears of each scan that changed its library.
	Events *live.Hub
	// Paces follows each running run's progress for its estimate of the
	// time left.
	Paces *task.Paces
	wake  chan struct{}
}

// NewRunner returns a Runner that checks for due tasks every 15 seconds.
func NewRunner(s *Scanner, tasks *task.Repo) *Runner {
	return &Runner{S: s, Tasks: tasks, Interval: 15 * time.Second, Paces: &task.Paces{}, wake: make(chan struct{}, 1)}
}

// nextNightly is the next occurrence of hour:00 in now's zone after now.
func nextNightly(now time.Time, hour int) time.Time {
	t := time.Date(now.Year(), now.Month(), now.Day(), hour, 0, 0, 0, now.Location())
	if !t.After(now) {
		t = time.Date(now.Year(), now.Month(), now.Day()+1, hour, 0, 0, 0, now.Location())
	}
	return t
}

// ScanKind is the kind of a library's scan task.
func ScanKind(libraryID uid.ID) string { return scanKindPrefix + libraryID.String() }

// Sync creates a nightly scan task for each library (due at once, so a new
// library scans promptly), the hourly metadata task, the on-demand Seek
// previews and Local metadata tasks, with Stations set the hourly Schedule
// stations task, with Purge set the daily Purge sync history task and with
// Smart set the hourly Smart lists task, with Discover set the daily Refresh
// discovery task, and removes the scan tasks of
// deleted libraries.
func (r *Runner) Sync() error {
	libs, err := r.S.Libraries.List()
	if err != nil {
		return err
	}
	tasks, err := r.Tasks.List()
	if err != nil {
		return err
	}
	byKind := map[string]*task.Task{}
	for _, t := range tasks {
		byKind[t.Kind] = t
	}
	now := r.S.Now().UTC()
	want := map[string]bool{MetadataKind: true}
	if byKind[MetadataKind] == nil {
		if err := r.Tasks.Create(&task.Task{Name: metadataName, Kind: MetadataKind, IntervalSeconds: new(int(metadataEvery.Seconds())), Enabled: true, NextRunAt: &now}, nil); err != nil {
			return err
		}
	}
	for _, k := range [][2]string{{PreviewsKind, previewsName}, {LocalKind, localName}} {
		if byKind[k[0]] == nil {
			if err := r.Tasks.Create(&task.Task{Name: k[1], Kind: k[0], Enabled: true, NextRunAt: &now}, nil); err != nil {
				return err
			}
		}
	}
	hourly := int(stationsEvery.Seconds())
	for _, k := range []struct {
		kind, name string
		on         bool
	}{{StationsKind, stationsName, r.Stations != nil}, {SmartKind, smartName, r.Smart != nil}} {
		switch t := byKind[k.kind]; {
		case !k.on:
		case t == nil:
			if err := r.Tasks.Create(&task.Task{Name: k.name, Kind: k.kind, IntervalSeconds: &hourly, Enabled: true, NextRunAt: &now}, nil); err != nil {
				return err
			}
		case t.IntervalSeconds == nil || *t.IntervalSeconds != hourly:
			t.IntervalSeconds = &hourly
			if err := r.Tasks.Update(t, nil); err != nil {
				return err
			}
		}
	}
	if r.Purge != nil && byKind[PurgeKind] == nil {
		if err := r.Tasks.Create(&task.Task{Name: purgeName, Kind: PurgeKind, IntervalSeconds: new(int(purgeEvery.Seconds())), Enabled: true, NextRunAt: &now}, nil); err != nil {
			return err
		}
	}
	if r.Discover != nil && byKind[DiscoverKind] == nil {
		if err := r.Tasks.Create(&task.Task{Name: discoverName, Kind: DiscoverKind, IntervalSeconds: new(int(discoverEvery.Seconds())), Enabled: true, NextRunAt: &now}, nil); err != nil {
			return err
		}
	}
	for _, l := range libs {
		want[ScanKind(l.ID)] = true
	}
	// Stale scan tasks go first: a library made again under its name keeps
	// the name but not the id, and task names are unique.
	for _, t := range tasks {
		if strings.HasPrefix(t.Kind, scanKindPrefix) && !want[t.Kind] {
			if err := r.Tasks.Delete(t.ID); err != nil {
				return err
			}
		}
	}
	for _, l := range libs {
		kind := ScanKind(l.ID)
		name := "Scan " + l.Name
		switch t := byKind[kind]; {
		case t == nil:
			if err := r.Tasks.Create(&task.Task{Name: name, Kind: kind, IntervalSeconds: new(86400), Enabled: true, NextRunAt: &now}, nil); err != nil {
				return err
			}
		case t.Name != name:
			t.Name = name
			if err := r.Tasks.Update(t, nil); err != nil {
				return err
			}
		}
	}
	if r.Watch != nil {
		r.Watch.Sync()
	}
	return nil
}

// Trigger makes a library's scan due now.
func (r *Runner) Trigger(libraryID uid.ID) error {
	return r.makeDue(ScanKind(libraryID))
}

func (r *Runner) makeDue(kind string) error {
	ts, err := r.Tasks.List()
	if err != nil {
		return err
	}
	for _, t := range ts {
		if t.Kind == kind {
			now := r.S.Now().UTC()
			if err := r.Tasks.Reschedule(t.ID, &now, t.RunRequestedAt); err != nil {
				return err
			}
			select {
			case r.wake <- struct{}{}:
			default:
			}
		}
	}
	return nil
}

// phase orders the tasks a tick runs: every library scan, with the quick
// scheduled tasks, before any metadata, remote metadata before local, local
// before smart lists, which read it, and those before thumbnails and seek
// previews. A task gives way to one of an earlier phase that is waiting.
func phase(kind string) int {
	switch kind {
	case MetadataKind:
		return 1
	case LocalKind:
		return 2
	case SmartKind:
		return 3
	case PreviewsKind:
		return 4
	}
	return 0
}

// Tick runs, one at a time, the first of the tasks waiting (see waiting),
// read again after each run so a pause, a disable or a task falling due
// mid-tick counts, until none is left or the first has run in this tick
// already: it gave way, or a later run made it due again, and the next
// tick, which making it due wakes, runs it.
func (r *Runner) Tick(ctx context.Context) error {
	ran := map[uid.ID]bool{}
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		ts, err := r.waiting()
		if err != nil || len(ts) == 0 || ran[ts[0].ID] {
			return err
		}
		ran[ts[0].ID] = true
		if err := r.execute(ctx, ts[0]); err != nil {
			return err
		}
	}
}

// waiting is every requested task and, unless paused, every due one, by
// phase, then requested before due, then in the order they were requested
// or fell due.
func (r *Runner) waiting() ([]*task.Task, error) {
	ts, err := r.Tasks.Requested()
	if err != nil {
		return nil, err
	}
	if r.Paused == nil || !r.Paused() {
		due, err := r.Tasks.Due(r.S.Now().UTC())
		if err != nil {
			return nil, err
		}
		for _, t := range due {
			if !slices.ContainsFunc(ts, func(d *task.Task) bool { return d.ID == t.ID }) {
				ts = append(ts, t)
			}
		}
	}
	slices.SortStableFunc(ts, func(a, b *task.Task) int { return cmp.Compare(phase(a.Kind), phase(b.Kind)) })
	return ts, nil
}

func (r *Runner) execute(ctx context.Context, t *task.Task) error {
	now := r.S.Now().UTC()
	// Rescheduling before the work lets a trigger that lands mid-run stand.
	if err := r.Tasks.Reschedule(t.ID, r.nextRun(t, now), nil); err != nil {
		return err
	}
	base := r.carried(t)
	run, err := r.Tasks.StartRun(t.ID, now)
	if err != nil {
		return err
	}
	defer r.Paces.Done(run.ID)
	// The work reports its share of what it found left; the run's progress
	// is that share of what was left of its task's progress at the start.
	report := func(p float64) {
		p = base + (1-base)*p
		r.Paces.Add(run.ID, r.S.Now().UTC(), p)
		if err := r.Tasks.SetProgress(run.ID, p); err != nil {
			logstore.Log("task").Warn("Could not save task progress", "task", t.Name, "err", err)
		}
	}
	report(0)
	summary, more, runErr := r.work(ctx, t, report)
	r.reconcileRequests(ctx, t)
	if runErr == nil && !more {
		report(1)
	}
	if summary != "" {
		if err := r.Tasks.SetSummary(run.ID, summary); err != nil {
			logstore.Log("task").Warn("Could not save task summary", "task", t.Name, "err", err)
		}
	}
	msg := ""
	if runErr != nil {
		msg = runErr.Error()
		logstore.Log("task").Error("Task failed", "task", t.Name, "err", runErr)
	}
	return r.Tasks.FinishRun(run.ID, msg, r.S.Now().UTC())
}

// reconcileRequests marks the requests the library now answers after a scan
// or a metadata run, which may have added titles.
func (r *Runner) reconcileRequests(ctx context.Context, t *task.Task) {
	if r.Requests == nil || t.Kind != MetadataKind && !strings.HasPrefix(t.Kind, scanKindPrefix) {
		return
	}
	if _, err := r.Requests(ctx); err != nil && ctx.Err() == nil {
		logstore.Log("task").Warn("Could not mark available requests", "task", t.Name, "err", err)
	}
}

// carried is where a run of a task that carries its work over between runs
// (phase above 0) starts: the progress its last run ended at short of 1, so
// the runs it gives way between, is stopped between or fails between read as
// one, or 0.
func (r *Runner) carried(t *task.Task) float64 {
	if phase(t.Kind) == 0 {
		return 0
	}
	last, err := r.Tasks.LastRun(t.ID)
	if err != nil || last.Status == task.Running || last.Progress >= 1 {
		return 0
	}
	return last.Progress
}

func (r *Runner) nextRun(t *task.Task, now time.Time) *time.Time {
	if strings.HasPrefix(t.Kind, scanKindPrefix) {
		id, err := uid.Parse(strings.TrimPrefix(t.Kind, scanKindPrefix))
		if err == nil {
			if lib, err := r.S.Libraries.Get(id); err == nil {
				n := nextNightly(now.Local(), lib.ScanHour).UTC()
				return &n
			}
		}
	}
	if t.Kind == StationsKind {
		n := now.Truncate(stationsEvery).Add(stationsEvery)
		return &n
	}
	if t.IntervalSeconds == nil {
		return nil
	}
	n := now.Add(time.Duration(*t.IntervalSeconds) * time.Second)
	return &n
}

// work does a run's work and reports whether it gave way with more to do.
func (r *Runner) work(ctx context.Context, t *task.Task, progress func(float64)) (string, bool, error) {
	plain := func(sum string, err error) (string, bool, error) { return sum, false, err }
	switch {
	case t.Kind == StationsKind && r.Stations != nil:
		return plain(r.Stations(ctx))
	case t.Kind == PurgeKind && r.Purge != nil:
		return plain(r.Purge(ctx))
	case t.Kind == SmartKind && r.Smart != nil:
		return plain(r.Smart(ctx))
	case t.Kind == DiscoverKind && r.Discover != nil:
		return plain(r.Discover(ctx))
	case t.Kind == MetadataKind || t.Kind == PreviewsKind || t.Kind == LocalKind:
		makeAll := r.S.MakePreviews
		switch t.Kind {
		case MetadataKind:
			makeAll = r.refreshMetadata
		case LocalKind:
			makeAll = r.S.MakeLocal
		}
		sum, more, err := makeAll(ctx, progress, r.ahead(t.Kind))
		if more || ctx.Err() != nil {
			// Due again now, so it runs after the tasks it gave way to, or
			// at the next start after a stop.
			err = errors.Join(err, r.makeDue(t.Kind))
		}
		return sum, more, err
	case strings.HasPrefix(t.Kind, scanKindPrefix):
		id, err := uid.Parse(strings.TrimPrefix(t.Kind, scanKindPrefix))
		if err != nil {
			return "", false, fmt.Errorf("bad task kind %q", t.Kind)
		}
		lib, err := r.S.Libraries.Get(id)
		if err != nil {
			return "", false, err
		}
		log := logstore.Log("scan")
		logstore.Msg("Scan started: ", logstore.Library.Of(lib.ID, lib.Name)).Info(log)
		sum, err := r.S.Scan(ctx, lib, progress)
		// A scan that fails partway may still have changed the library.
		if sum.changed() {
			r.Events.Publish(live.Event{Kind: live.Library, LibraryID: &id})
		}
		if err != nil {
			logstore.Msg("Scan of ", logstore.Library.Of(lib.ID, lib.Name), " failed: "+sum.String()).Error(log, "err", err)
			return sum.String(), false, err
		}
		logstore.Msg("Scan of ", logstore.Library.Of(lib.ID, lib.Name), " finished: "+sum.String()).Info(log)
		return sum.String(), false, errors.Join(r.S.Libraries.MarkScanned(id, r.S.Now().UTC()),
			r.makeDue(MetadataKind), r.makeDue(LocalKind), r.makeDue(PreviewsKind))
	}
	return "", false, fmt.Errorf("unknown task kind %q", t.Kind)
}

// refreshMetadata is a Refresh metadata run (see Scanner.RetryDue) and its
// summary: "2 metadata lookups failed, more to do", or "" with neither.
func (r *Runner) refreshMetadata(ctx context.Context, _ func(float64), yield func() bool) (string, bool, error) {
	failed, more, err := r.S.RetryDue(ctx, retryBatch, yield)
	var parts []string
	if failed > 0 {
		parts = append(parts, plural(failed, "metadata lookup")+" failed")
	}
	if more {
		parts = append(parts, "more to do")
	}
	return strings.Join(parts, ", "), more, err
}

// ahead reports whether a task of an earlier phase than self's is one Tick
// would run now, so a long run of self gives way to it.
func (r *Runner) ahead(self string) func() bool {
	return func() bool {
		ts, err := r.waiting()
		return err == nil && len(ts) > 0 && phase(ts[0].Kind) < phase(self)
	}
}

// Run is the scheduler loop. It fails runs a crash left running, making an
// interrupted Refresh metadata, Local metadata or Seek previews run due
// again, so it resumes at once rather than at its next scan or hour, then
// syncs and ticks until ctx ends.
func (r *Runner) Run(ctx context.Context) {
	ids, err := r.Tasks.FailInterrupted(r.S.Now().UTC())
	if err != nil {
		logstore.Log("task").Error("Could not fail interrupted runs", "err", err)
	}
	for _, id := range ids {
		if t, err := r.Tasks.Get(id); err == nil && phase(t.Kind) > 0 {
			if err := r.makeDue(t.Kind); err != nil {
				logstore.Msg("Could not resume ", logstore.Task.Of(t.ID, t.Name)).Error(logstore.Log("task"), "err", err)
			}
		}
	}
	tick := time.NewTicker(r.Interval)
	defer tick.Stop()
	for ctx.Err() == nil {
		if err := errors.Join(r.Sync(), r.Tick(ctx)); err != nil && ctx.Err() == nil && !errors.Is(err, db.ErrNotFound) {
			logstore.Log("task").Error("Scheduler error", "err", err)
		}
		select {
		case <-ctx.Done():
		case <-tick.C:
		case <-r.wake:
		}
	}
}
