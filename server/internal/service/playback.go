package service

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"maps"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/device"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/live"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/mediafile"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playback"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/playlist"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/progress"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/session"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/transcode"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/watchstate"
)

// ErrNothingPlayable means no plan entry fits what the client reported.
var ErrNothingPlayable = errors.New("nothing the client reported can play this file")

const (
	// StallGrace is how long after its encoder starts, or after a Watch
	// together sync jump, a session's stalls are its player filling its
	// buffer, not its link failing: about one segment's encoding and
	// download.
	StallGrace = transcode.SegmentSeconds * time.Second
	// liftFactor is how many times the bottom standard rung's bitrate the
	// player must measure to have the floor rung lifted, so a link that only
	// just carries that rung keeps the floor.
	liftFactor = 2
)

// PlaybackService runs sessions: it decides plans, walks them on failure,
// re-decides on a mid-playback group change and owns the encoders.
//
// The snapshot and track choice of each open session live in memory only;
// after a restart a session keeps its stored plan and group updates answer
// continue until the client starts a new session.
type PlaybackService struct {
	sessions *session.Repo
	files    *mediafile.Repo
	devices  *device.Repo
	Engine   *transcode.Manager
	// Hardware is whether the host encodes video in hardware; without it,
	// plans convert only in software.
	Hardware bool
	// Events hears of every session that starts, ends or moves, but those
	// tuned in to a station.
	Events *live.Hub
	// channels is set by NewChannelService; a station's session is its.
	channels *ChannelService
	// The rest are set by New, for Open.
	progress  *ProgressService
	together  *WatchTogetherService
	playlists *playlist.Repo
	watch     *watchstate.Repo
	// StallGrace is the grace in force; tests shorten it.
	StallGrace time.Duration

	mu   sync.Mutex
	live map[uid.ID]*liveSession
}

type liveSession struct {
	snap playback.Snapshot
	sel  playback.Selection
	// serverMoved is set when the server failed movedFrom, the entry the
	// client was playing, so the client's own failure report for it is not a
	// second one.
	serverMoved bool
	movedFrom   int
	// jumped is the latest Watch together sync jump the player reported.
	jumped time.Time
}

// NewPlaybackService returns a PlaybackService over the repositories and engine.
func NewPlaybackService(sessions *session.Repo, files *mediafile.Repo, devices *device.Repo, engine *transcode.Manager) *PlaybackService {
	return &PlaybackService{sessions: sessions, files: files, devices: devices, Engine: engine, Hardware: transcode.Hardware(), StallGrace: StallGrace,
		live: map[uid.ID]*liveSession{}}
}

// Media loads a file and its probed tracks in the decision's terms.
func (p *PlaybackService) Media(fileID uid.ID) (*mediafile.File, playback.Media, error) {
	f, err := p.files.File(fileID)
	if err != nil {
		return nil, playback.Media{}, err
	}
	tracks, err := p.files.Tracks(fileID, "")
	if err != nil {
		return nil, playback.Media{}, err
	}
	m := playback.Media{Container: f.Container, SizeBytes: f.SizeBytes, Tracks: tracks}
	if f.Bitrate != nil {
		m.Bitrate = *f.Bitrate
	}
	if f.DurationMs != nil {
		m.DurationMs = *f.DurationMs
	}
	return f, m, nil
}

// Live returns an open session's snapshot and track choice, if this process
// started it.
func (p *PlaybackService) Live(id uid.ID) (playback.Snapshot, playback.Selection, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	l, ok := p.live[id]
	if !ok {
		return playback.Snapshot{}, playback.Selection{}, false
	}
	return l.snap, l.sel, true
}

// Plan decides how a client would play a file now; it opens nothing and
// holds no transcode slot.
func (p *PlaybackService) Plan(fileID uid.ID, snap playback.Snapshot, sel playback.Selection) ([]*session.PlanEntry, error) {
	_, m, err := p.Media(fileID)
	if err != nil {
		return nil, err
	}
	plan := p.decide(m, snap, sel)
	if len(plan) == 0 {
		return nil, ErrNothingPlayable
	}
	return plan, nil
}

// decide is playback.Decide less the streams the server cannot serve of m:
// a stream's segments are counted from the file's length, and a host
// without a hardware encoder converts only in software.
func (p *PlaybackService) decide(m playback.Media, snap playback.Snapshot, sel playback.Selection) []*session.PlanEntry {
	plan := playback.Decide(m, snap, sel)
	if m.DurationMs <= 0 {
		plan = slices.DeleteFunc(plan, func(e *session.PlanEntry) bool { return e.Verdict != session.DirectPlay })
	}
	if !p.Hardware {
		plan = slices.DeleteFunc(plan, func(e *session.PlanEntry) bool { return e.Encoder == session.EncoderHardware })
	}
	return plan
}

// Menu is playback.Menu less the sizes the server cannot serve of m, as
// decide drops their entries.
func (p *PlaybackService) Menu(m playback.Media, snap playback.Snapshot, sel playback.Selection) []playback.Rung {
	rungs := playback.Menu(m, snap, sel)
	if m.DurationMs <= 0 {
		rungs = slices.DeleteFunc(rungs, func(r playback.Rung) bool { return r.Verdict != session.DirectPlay })
	}
	return rungs
}

// OnDisk keeps the files that are on disk now and sets each file's missing
// mark to match, the mark being only as fresh as the last scan.
func (p *PlaybackService) OnDisk(files []*mediafile.File) ([]*mediafile.File, error) {
	now := time.Now().UTC()
	var out []*mediafile.File
	for _, f := range files {
		at := &now
		if _, err := os.Stat(f.Path); err == nil {
			at, out = nil, append(out, f)
		}
		if err := p.files.SetMissing(f, at); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// Best is the file of files the client plays best now, by playback.Best
// over the plans Plan decides; ErrNothingPlayable when it can play none.
func (p *PlaybackService) Best(files []*mediafile.File, snap playback.Snapshot, sel playback.Selection) (*mediafile.File, error) {
	return p.best(files, snap, sel, p.decide)
}

// best is Best over the plans plan decides.
func (p *PlaybackService) best(files []*mediafile.File, snap playback.Snapshot, sel playback.Selection,
	plan func(playback.Media, playback.Snapshot, playback.Selection) []*session.PlanEntry) (*mediafile.File, error) {
	opts := make([]playback.Option, len(files))
	for i, f := range files {
		_, m, err := p.Media(f.ID)
		if err != nil {
			return nil, err
		}
		opts[i] = playback.Option{Media: m, Plan: plan(m, snap, sel)}
	}
	i := playback.Best(opts, snap, sel)
	if i < 0 {
		return nil, ErrNothingPlayable
	}
	return files[i], nil
}

func newKey() (string, error) {
	b := make([]byte, 16)
	_, err := rand.Read(b)
	return hex.EncodeToString(b), err
}

// logDecision records the verdict chosen for a session and, when it is not
// direct play, why.
func (p *PlaybackService) logDecision(s *session.Session, what string, snap playback.Snapshot, sel playback.Selection, e *session.PlanEntry) {
	_, m, err := p.Media(s.MediaFileID)
	if err != nil {
		return
	}
	logstore.Msg("Session ", logstore.Session.Of(s.ID, ""), " "+what+": "+e.Verdict).Info(logstore.Log("playback"),
		"session_id", s.ID, "item_id", s.ItemID, "transcode_reason", playback.Reason(m, snap, sel, e))
}

// Start decides s's plan, stores the session and points it at the first
// entry the server can run now.
func (p *PlaybackService) Start(s *session.Session, snap playback.Snapshot, sel playback.Selection) error {
	plan, err := p.Plan(s.MediaFileID, snap, sel)
	if err != nil {
		return err
	}
	if err := p.open(s, plan, snap, sel); err != nil {
		return err
	}
	if err := p.activate(s); err != nil {
		return err
	}
	p.announce(s, live.Started)
	return nil
}

// PlaybackStart is what a profile opens a session to play: edition
// EditionID of Item in file FileID, on DeviceID from ClientIP; from the playlist From, which the
// profile may read, at row Index, or from the collection CollectionID,
// which it may see; at PositionMs, or nil or negative to resume where the
// profile left the edition.
type PlaybackStart struct {
	Profile      *account.Account
	Item         *item.Item
	EditionID    uid.ID
	FileID       uid.ID
	DeviceID     uid.ID
	ClientIP     string
	From         *playlist.Playlist
	Index        *int
	CollectionID *uid.ID
	PositionMs   *int64
	Snapshot     playback.Snapshot
	Selection    playback.Selection
}

// Open moves the profile's progress through the container it plays from,
// starts the session, takes the device out of Watch togethers on another
// title, and stamps the playlist played by its owner. ErrNotInOrder means
// Item is not in the container's play order.
func (p *PlaybackService) Open(o PlaybackStart) (*session.Session, error) {
	browsing := BrowseAudienceFor(o.Profile)
	// Playing a row of a container moves the profile's place there, and a
	// finish of the session moves it on.
	var inPlaylist, inCollection *uid.ID
	now := time.Now().UTC().Truncate(time.Millisecond)
	if o.Index != nil && KeepsProgress(o.From) {
		m := ProgressMove{Index: *o.Index, ItemID: o.Item.ID}
		if _, err := p.progress.MoveTold(progress.Playlist, o.Profile.ID, o.From.ID, m, now, browsing); err != nil {
			return nil, err
		}
		inPlaylist = &o.From.ID
	}
	if o.CollectionID != nil {
		if _, err := p.progress.MoveTold(progress.Collection, o.Profile.ID, *o.CollectionID, ProgressMove{ItemID: o.Item.ID}, now, browsing); err != nil {
			return nil, err
		}
		inCollection = o.CollectionID
	}
	pos := int64(-1)
	if o.PositionMs != nil {
		pos = *o.PositionMs
	}
	if pos < 0 {
		pos = 0
		if w, err := p.watch.Get(o.Profile.ID, o.Item.ID); err == nil && w.EditionID != nil && *w.EditionID == o.EditionID {
			pos = w.PositionMs
		}
	}
	s := &session.Session{DeviceID: o.DeviceID, AccountID: o.Profile.ID, ItemID: o.Item.ID, MediaFileID: o.FileID, PositionMs: pos,
		ClientIP: o.ClientIP, PlaylistID: inPlaylist, CollectionID: inCollection}
	if err := p.Start(s, o.Snapshot, o.Selection); err != nil {
		return nil, err
	}
	// Music plays on while its listener waits in a Watch together.
	if o.Item.Kind != item.Song {
		if err := p.together.LeaveDevice(s.DeviceID, &o.Item.ID); err != nil {
			return nil, err
		}
	}
	// Only the owner's play stamps the playlist, for their Recently played.
	if o.From != nil && o.From.AccountID == o.Profile.ID {
		if err := p.playlists.MarkPlayed(o.From.ID, s.StartedAt); err != nil {
			return nil, err
		}
	}
	return s, nil
}

// open stores s with plan as the one open session of its device.
func (p *PlaybackService) open(s *session.Session, plan []*session.PlanEntry, snap playback.Snapshot, sel playback.Selection) error {
	// One device plays one stream; what it played before is abandoned and
	// must not keep an encoder or a transcode slot.
	if err := p.EndDevice(s.DeviceID); err != nil {
		return err
	}
	var err error
	if s.StreamKey, err = newKey(); err != nil {
		return err
	}
	local := snap.Network.Local
	s.Local = &local
	if err := p.sessions.Create(s, plan); err != nil {
		return err
	}
	p.mu.Lock()
	p.live[s.ID] = &liveSession{snap: snap, sel: sel}
	p.mu.Unlock()
	p.logDecision(s, "started", snap, sel, plan[0])
	p.Signal(s.ID, live.Started)
	return nil
}

// Signal tells admins following every session of a change to one.
func (p *PlaybackService) Signal(id uid.ID, change string) {
	p.Events.Publish(live.Event{Kind: live.Session, Change: change, SessionID: ref(id)})
}

// PlayingWithin is how recently a session must have reported to count as
// still playing; reports come every 10 seconds.
const PlayingWithin = 30 * time.Second

// Playing lists what an account plays now on any device, newest first:
// its open sessions that reported within PlayingWithin, stations aside.
func (p *PlaybackService) Playing(accountID uid.ID) ([]*session.Session, error) {
	return p.sessions.Playing(accountID, time.Now().Add(-PlayingWithin))
}

// announce tells the profile's devices of a video's session; a station's or
// a song's changes nothing they show.
func (p *PlaybackService) announce(s *session.Session, change string) {
	if s.Station {
		return
	}
	if _, m, err := p.Media(s.MediaFileID); err == nil && playback.Song(m) {
		return
	}
	p.tell(s, change)
}

func (p *PlaybackService) tell(s *session.Session, change string) {
	p.Events.Publish(live.Event{Kind: live.Playback, Change: change, AccountIDs: []uid.ID{s.AccountID}, ItemID: ref(s.ItemID), SessionID: ref(s.ID),
		DeviceID: ref(s.DeviceID)})
}

// ended frees an ended session's encoder and slot and announces it.
func (p *PlaybackService) ended(id uid.ID, change string, err error) error {
	p.Forget(id)
	if err != nil {
		return err
	}
	p.Signal(id, change)
	if s, err := p.sessions.Get(id); err == nil {
		p.announce(s, change)
	}
	return nil
}

// Move ends a session because the device toDeviceID takes its title over.
func (p *PlaybackService) Move(id, toDeviceID uid.ID) error {
	return p.ended(id, live.Moved, p.sessions.Move(id, toDeviceID, time.Now().UTC()))
}

// activate holds a transcode slot while the current entry converts video.
// A full engine is a server failure: the entry is marked bad and the next
// one tried; with none left the session ends with transcode.ErrBusy.
func (p *PlaybackService) activate(s *session.Session) error {
	for {
		plan, err := p.sessions.Plan(s.ID)
		if err != nil {
			return err
		}
		if s.CurrentEntry >= len(plan) || plan[s.CurrentEntry].VideoAction != session.ActionConvert {
			p.Engine.Release(s.ID)
			return nil
		}
		if p.Engine.Acquire(s.ID) == nil {
			return nil
		}
		next, err := p.sessions.FailEntry(s.ID, s.CurrentEntry, session.ServerFailure+transcode.ErrBusy.Error())
		if errors.Is(err, session.ErrMoved) {
			s.CurrentEntry = next
			continue
		}
		if errors.Is(err, db.ErrNotFound) {
			_ = p.End(s.ID)
			return transcode.ErrBusy
		}
		if err != nil {
			return err
		}
		s.CurrentEntry = next
	}
}

// Update applies a mid-playback change and re-decides. It reports restart
// when the best entry changed; the session then points at the new plan's
// first entry and keeps its position.
func (p *PlaybackService) Update(s *session.Session, change func(*playback.Snapshot, *playback.Selection)) (bool, error) {
	p.mu.Lock()
	l, ok := p.live[s.ID]
	if !ok {
		p.mu.Unlock()
		return false, nil
	}
	wasAirPlay := l.snap.Display.AirPlay
	change(&l.snap, &l.sel)
	snap, sel := l.snap, l.sel
	p.mu.Unlock()
	if p.channels != nil && p.channels.Tuned(s.ID) {
		return p.channels.changed(s, snap, sel)
	}
	plan, err := p.Plan(s.MediaFileID, snap, sel)
	if errors.Is(err, ErrNothingPlayable) {
		return false, nil // keep what plays rather than stop
	}
	if err != nil {
		return false, err
	}
	cur, err := p.sessions.Plan(s.ID)
	if err != nil {
		return false, err
	}
	// What the client refused in this session stays out of its new plan.
	plan = playback.Without(plan, slices.DeleteFunc(slices.Clone(cur), func(e *session.PlanEntry) bool {
		return !e.Bad || strings.HasPrefix(e.BadReason, session.ServerFailure)
	}))
	// An HLS master playlist lists subtitle renditions only for AirPlay, so
	// its player reloads when the route crosses it.
	if s.CurrentEntry < len(cur) && plan[0].Same(cur[s.CurrentEntry]) &&
		(snap.Display.AirPlay == wasAirPlay || plan[0].Verdict == session.DirectPlay) {
		return false, nil
	}
	if err := p.sessions.ReplacePlan(s.ID, plan); err != nil {
		return false, err
	}
	if s.StreamKey, err = newKey(); err != nil {
		return false, err
	}
	if err := p.sessions.SetStreamKey(s.ID, s.StreamKey); err != nil {
		return false, err
	}
	s.CurrentEntry = 0
	p.Engine.Stop(s.ID)
	p.logDecision(s, "re-decided after a change", snap, sel, plan[0])
	return true, p.activate(s)
}

// ClientFailed marks the entry the client was playing bad and moves down
// the plan; db.ErrNotFound means nothing is left. A report for an entry the
// server already failed only restarts the client on the current one.
func (p *PlaybackService) ClientFailed(s *session.Session, reason string) error {
	p.mu.Lock()
	l := p.live[s.ID]
	moved := l != nil && l.serverMoved
	from := 0
	if moved {
		l.serverMoved, from = false, l.movedFrom
	}
	p.mu.Unlock()
	if moved {
		logstore.Msg("Session ", logstore.Session.Of(s.ID, ""), fmt.Sprintf(": client failure on plan entry %d, which the server already left for plan entry %d", from, s.CurrentEntry)).
			Info(logstore.Log("playback"), "session_id", s.ID, "item_id", s.ItemID, "device_id", s.DeviceID, "reason", reason)
		return nil
	}
	plan, err := p.sessions.Plan(s.ID)
	if err != nil {
		return err
	}
	verdict := ""
	if s.CurrentEntry < len(plan) {
		verdict = plan[s.CurrentEntry].Verdict
	}
	model := []any{"unknown"}
	if d, err := p.devices.Get(s.DeviceID); err == nil {
		model = []any{d.Platform + " ", logstore.Device.Of(d.ID, d.Name)}
	}
	log := logstore.Log("playback").With("session_id", s.ID, "item_id", s.ItemID)
	logstore.Msg(slices.Concat([]any{"Session ", logstore.Session.Of(s.ID, ""), ": client failed on " + verdict + " ("}, model, []any{")"})...).
		Warn(log, "device_id", s.DeviceID, "reason", reason)
	if p.channels != nil && p.channels.Tuned(s.ID) {
		return p.channels.failed(s)
	}
	next, err := p.sessions.FailEntry(s.ID, s.CurrentEntry, reason)
	if errors.Is(err, session.ErrMoved) {
		// The report is about an entry already left; the client restarts on
		// the one in use.
		s.CurrentEntry = next
		return nil
	}
	if err != nil {
		logstore.Msg("Session ", logstore.Session.Of(s.ID, ""), ": no entries left to fall back to").Warn(log)
		return err
	}
	logstore.Msg("Session ", logstore.Session.Of(s.ID, ""), ": falling back to plan entry ", next).Info(log)
	s.CurrentEntry = next
	p.Engine.Stop(s.ID)
	return p.activate(s)
}

// ServerFailed marks entry bad after an encoder failure, or after a wait
// for keyframes that ran out (context.DeadlineExceeded), if the session is
// still on it, and moves down the plan.
func (p *PlaybackService) ServerFailed(s *session.Session, entry int, cause error) {
	if s.CurrentEntry != entry {
		return
	}
	next, err := p.sessions.FailEntry(s.ID, entry, session.ServerFailure+cause.Error())
	if errors.Is(err, session.ErrMoved) {
		return // another report moved it, and the encoder is the new entry's
	}
	log := logstore.Log("playback").With("session_id", s.ID, "item_id", s.ItemID)
	if errors.Is(cause, context.DeadlineExceeded) {
		logstore.Msg("Session ", logstore.Session.Of(s.ID, ""), fmt.Sprintf(": keyframes not ready for plan entry %d; converting instead", entry)).Warn(log, "err", cause)
	} else {
		logstore.Msg("Session ", logstore.Session.Of(s.ID, ""), ": encoder failure on plan entry ", entry).Error(log, "err", cause)
	}
	p.Engine.Stop(s.ID)
	if errors.Is(err, db.ErrNotFound) {
		logstore.Msg("Session ", logstore.Session.Of(s.ID, ""), ": no entries left to fall back to").Error(log)
		_ = p.End(s.ID)
		return
	}
	if err != nil {
		return
	}
	p.mu.Lock()
	if l := p.live[s.ID]; l != nil {
		if !l.serverMoved {
			l.movedFrom = entry
		}
		l.serverMoved = true
	}
	p.mu.Unlock()
	s.CurrentEntry = next
	if err := p.activate(s); err != nil {
		logstore.Msg("Session ", logstore.Session.Of(s.ID, ""), ": no fallback available").Error(log, "err", err)
	}
}

// Telemetry stores a throughput report and runs the slow loop, which puts
// the floor rung under an Auto ladder or lifts it, as floorDue decides, by
// restarting s. It reports whether s restarted.
func (p *PlaybackService) Telemetry(s *session.Session, v *session.Sample) (bool, error) {
	if err := p.sessions.AddSample(v); err != nil {
		return false, err
	}
	floor, due, err := p.floorDue(s)
	if !due || err != nil {
		return false, err
	}
	change := "lifted"
	if floor {
		change = "added"
	}
	logstore.Msg("Session ", logstore.Session.Of(s.ID, ""), ": floor rung "+change).
		Info(logstore.Log("playback"), "session_id", s.ID, "item_id", s.ItemID, "measured_bitrate", v.MeasuredBitrate, "stall_count", v.StallCount)
	return p.Update(s, func(sn *playback.Snapshot, _ *playback.Selection) { sn.Floor = floor })
}

// floorDue reports whether s's floor rung is due to go in (floor true) or
// to be lifted (floor false). In Auto, three samples in a row on the
// ladder's bottom rung with the stall count rising across them, the first
// taken once stalls count, put it in; with it in, three in a row measuring
// at least liftFactor times the bottom standard rung's bitrate with no new
// stall lift it.
func (p *PlaybackService) floorDue(s *session.Session) (floor, due bool, err error) {
	snap, _, ok := p.Live(s.ID)
	if !ok {
		return false, false, nil
	}
	plan, err := p.sessions.Plan(s.ID)
	if err != nil || s.CurrentEntry >= len(plan) || !playback.Auto(snap, plan[s.CurrentEntry]) {
		return false, false, err
	}
	_, m, err := p.Media(s.MediaFileID)
	if err != nil {
		return false, false, err
	}
	last, err := p.sessions.Samples(s.ID, 3)
	if err != nil || len(last) < 3 {
		return false, false, err
	}
	standard := *plan[s.CurrentEntry]
	standard.Floor = false
	rungs := playback.Rungs(&standard, playback.VideoTrack(m))
	bottom := rungs[len(rungs)-1]
	if snap.Floor {
		for _, v := range last {
			if v.MeasuredBitrate < liftFactor*bottom.Bitrate {
				return false, false, nil
			}
		}
		return false, last[2].StallCount <= last[0].StallCount, nil
	}
	if last[0].At.Before(p.stallsCountFrom(s.ID)) {
		return false, false, nil
	}
	for _, v := range last {
		if v.RungHeight == nil || *v.RungHeight != bottom.Height {
			return false, false, nil
		}
	}
	return true, last[2].StallCount > last[0].StallCount, nil
}

// stallsCountFrom is StallGrace after the later of the start of the
// session's latest encoder run and its player's latest sync jump.
func (p *PlaybackService) stallsCountFrom(id uid.ID) time.Time {
	from, _ := p.Engine.Started(id)
	p.mu.Lock()
	if l := p.live[id]; l != nil && l.jumped.After(from) {
		from = l.jumped
	}
	p.mu.Unlock()
	return from.Add(p.StallGrace)
}

// SyncJumped records and logs a Watch together sync jump of s's player to
// positionMs, driftMs off before it when known.
func (p *PlaybackService) SyncJumped(s *session.Session, positionMs int64, driftMs *int64) {
	p.mu.Lock()
	if l := p.live[s.ID]; l != nil {
		l.jumped = time.Now()
	}
	p.mu.Unlock()
	off := ""
	if driftMs != nil {
		d, side := time.Duration(*driftMs)*time.Millisecond, "ahead"
		if d < 0 {
			side = "behind"
		}
		off = fmt.Sprintf(", %s %s", d.Abs(), side)
	}
	logstore.Msg("Session ", logstore.Session.Of(s.ID, ""), fmt.Sprintf(": Watch together sync jump to %s%s", time.Duration(positionMs)*time.Millisecond, off)).
		Info(logstore.Log("playback"), "session_id", s.ID, "item_id", s.ItemID, "device_id", s.DeviceID)
}

// End closes a session and frees its encoder and slot. The row ends first so
// a segment request in between cannot start an encoder for it.
func (p *PlaybackService) End(id uid.ID) error {
	return p.ended(id, live.Ended, p.sessions.End(id, time.Now().UTC()))
}

// Stop is End by an admin, with message for the viewer. The profile's
// devices hear of it whatever the session plays, so its own device stops.
func (p *PlaybackService) Stop(id uid.ID, message string) error {
	err := p.sessions.Stop(id, message, time.Now().UTC())
	p.Forget(id)
	if err != nil {
		return err
	}
	p.Signal(id, live.Ended)
	if s, err := p.sessions.Get(id); err == nil {
		p.tell(s, live.Ended)
	}
	return nil
}

// EndDevice ends every open session of a device.
func (p *PlaybackService) EndDevice(deviceID uid.ID) error {
	open, err := p.sessions.ActiveByDevice(deviceID)
	if err != nil {
		return err
	}
	for _, o := range open {
		if err := p.End(o.ID); err != nil && !errors.Is(err, db.ErrNotFound) {
			return err
		}
	}
	return nil
}

// Closed frees a session whose row another service ended, as Forget does,
// and tells admins following every session.
func (p *PlaybackService) Closed(id uid.ID) {
	p.Forget(id)
	p.Signal(id, live.Ended)
}

// Forget frees a session's encoder, slot and live state without touching
// its row.
func (p *PlaybackService) Forget(id uid.ID) {
	if p.channels != nil {
		p.channels.leave(id)
	}
	p.Engine.Stop(id)
	p.Engine.Release(id)
	p.mu.Lock()
	delete(p.live, id)
	p.mu.Unlock()
}

// Reap ends sessions not updated since cutoff, so an abandoned player does
// not hold an encoder or a transcode slot, and forgets those whose row is
// gone, those started before a restart included.
func (p *PlaybackService) Reap(cutoff time.Time) error {
	// Taken before the rows are read, so a session started in between is not
	// mistaken for one whose row is gone.
	p.mu.Lock()
	gone := maps.Clone(p.live)
	p.mu.Unlock()
	encoding := p.Engine.Encoding()
	active, err := p.sessions.Active()
	if err != nil {
		return err
	}
	for _, s := range active {
		delete(gone, s.ID)
		encoding = slices.DeleteFunc(encoding, func(id uid.ID) bool { return id == s.ID })
	}
	for id, l := range gone {
		p.mu.Lock()
		same := p.live[id] == l
		p.mu.Unlock()
		if same {
			p.Forget(id)
		}
	}
	for _, id := range encoding {
		p.mu.Lock()
		_, live := p.live[id]
		p.mu.Unlock()
		// A channel's source is its listeners' to keep.
		if !live && (p.channels == nil || !p.channels.sourcing(id)) {
			p.Forget(id)
		}
	}
	for _, s := range active {
		if s.ModifiedAt.Before(cutoff) {
			if err := p.End(s.ID); err != nil && !errors.Is(err, db.ErrNotFound) {
				return err
			}
		}
	}
	return nil
}
