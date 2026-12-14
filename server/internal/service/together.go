package service

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/live"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/together"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

const (
	// Present is how recently a member must have polled to count as there;
	// it outlasts a held poll.
	Present = 30 * time.Second
	// QuietEnd ends a Watch together none of whose members polled for it.
	QuietEnd = time.Minute
	// Drift is how far apart two positions may be and still be in sync.
	Drift = 500 * time.Millisecond
	// Lead is the most time between an action and the instant it takes
	// effect, and what a member that reports nothing needs to hear of it
	// first.
	Lead = time.Second
	// MinLead is the least, however quick the members say their links are.
	MinLead = 300 * time.Millisecond
	// LinkMargin is added to a member's round trip for the jitter of the
	// next one.
	LinkMargin = 200 * time.Millisecond
	// Hold is the longest a poll waits for a change.
	Hold = 25 * time.Second
	// CheckIn is the longest a poll waits while a hold is in progress, so a
	// device that polls on checks in at least that often.
	CheckIn = 2 * time.Second
	// Unresponsive is how long a device that waits may go without
	// checking in before a hold shows it NotResponding.
	Unresponsive = 5 * time.Second
)

// A device's status in a hold. A device reports every one but
// NotResponding, which the server decides.
const (
	Opening       = "opening"
	Starting      = "starting"
	Buffering     = "buffering"
	Ready         = "ready"
	NotResponding = "not_responding"
)

var (
	// ErrTogetherConflict wraps every refusal answered as a conflict: joining
	// one that has ended or that the device is already in, and changing the
	// play state of one that has ended.
	ErrTogetherConflict = errors.New("watch together")
	// ErrNotMember refuses a household profile changing one they are not in.
	ErrNotMember = errors.New("not in this watch together")
)

func conflict(why string) error { return fmt.Errorf("%w: %s", ErrTogetherConflict, why) }

// WatchTogetherService runs Watch together: opening, joining, leaving and
// the shared play state its members follow. Every change happens under one lock, so two
// members acting at once are applied one after the other. Every member may
// see the title: to an audience that may not, a Watch together is not found.
// Beyond its members, it is found only by the profiles who see every one of
// them, as FindsTogether has it.
type WatchTogetherService struct {
	repo     *together.Repo
	items    *item.Repo
	accounts *account.Repo
	mu       sync.Mutex
	// changed holds, per Watch together, a channel closed on its next change.
	changed map[uid.ID]chan struct{}
	// needs holds, per Watch together and device, what the device's latest
	// poll said it needs to hear of an action and act on it; a device with
	// none is taken to need Lead.
	needs map[uid.ID]map[uid.ID]time.Duration
	// waits holds, per Watch together, the devices that wait for everyone,
	// with each one's latest check-in.
	waits map[uid.ID]map[uid.ID]time.Time
	// holds holds the hold in progress of each Watch together that has one.
	// shortcut: holds and waits live in memory, so a restart leaves a held one paused with no hold; persist them if that shows.
	holds map[uid.ID]*hold
	// Now is the clock for quiet, presence and the shared position;
	// tests replace it.
	Now func() time.Time
	// Hold is how long Wait waits; tests shorten it.
	Hold time.Duration
	// CheckIn is how long Wait waits during a hold; tests shorten it.
	CheckIn time.Duration
	// Events hears of each one opened, joined, left and ended; play, pause
	// and seek are the held poll's to tell.
	Events *live.Hub
}

func (s *WatchTogetherService) announce(v Shared, change string, sessionID *uid.ID) {
	s.Events.Publish(live.Event{Kind: live.WatchTogether, Change: change, MemberIDs: v.accountIDs(), ItemID: new(v.W.ItemID),
		WatchTogetherID: new(v.W.ID), SessionID: sessionID})
}

// NewWatchTogetherService returns a WatchTogetherService over repo, whose
// titles are in items and profiles in accounts.
func NewWatchTogetherService(repo *together.Repo, items *item.Repo, accounts *account.Repo) *WatchTogetherService {
	return &WatchTogetherService{repo: repo, items: items, accounts: accounts, changed: map[uid.ID]chan struct{}{},
		needs: map[uid.ID]map[uid.ID]time.Duration{}, waits: map[uid.ID]map[uid.ID]time.Time{}, holds: map[uid.ID]*hold{},
		Now: time.Now, Hold: Hold, CheckIn: CheckIn}
}

// hold keeps everyone paused on positionMs until every device that waits
// is ready, then starts them together; status is what each device reported
// for it.
type hold struct {
	id         uid.ID
	positionMs int64
	status     map[uid.ID]string
}

// HoldState is a hold in progress as members see it: a row per present member
// device, the earliest to join first.
type HoldState struct {
	ID         uid.ID
	PositionMs int64
	Devices    []HoldDevice
}

// HoldDevice is one member device's status in a hold.
type HoldDevice struct {
	Member *together.Member
	Status string
}

// name is a profile's name, empty if it is gone.
func (s *WatchTogetherService) name(accountID uid.ID) string {
	if a, err := s.accounts.Get(accountID); err == nil {
		return a.Name
	}
	return ""
}

// logged logs what a member's profile did in v.
func (s *WatchTogetherService) logged(v Shared, accountID uid.ID, what string, args ...any) {
	logstore.Msg(logstore.Profile.Of(accountID, s.name(accountID)), " "+what).
		Info(logstore.Log("playback"), append([]any{"watch_together_id", v.W.ID, "item_id", v.W.ItemID}, args...)...)
}

// FindsTogether reports whether a profile finds a Watch together whose
// members are the profiles memberIDs: as one of them, or by seeing every
// one, as account.Repo.Sees has it. One with no members is found by nobody.
func FindsTogether(accounts *account.Repo, accountID uid.ID, memberIDs []uid.ID) (bool, error) {
	if slices.Contains(memberIDs, accountID) {
		return true, nil
	}
	for _, id := range memberIDs {
		if ok, err := accounts.Sees(&account.Account{ID: accountID}, id); err != nil || !ok {
			return false, err
		}
	}
	return len(memberIDs) > 0, nil
}

// save writes w as changed by the profile by, nil when none acted, and
// wakes everyone waiting on it. Callers hold mu.
func (s *WatchTogetherService) save(w *together.Together, by *uid.ID) error {
	if ch, ok := s.changed[w.ID]; ok {
		close(ch)
		delete(s.changed, w.ID)
	}
	return s.repo.Update(w, by)
}

// Report records what the device's poll or action says it needs, as the
// round trip it measured and the least its player takes to start on time;
// both nil, or no round trip, is nothing, which needs Lead. Called with
// every poll and action, so a client that stops reporting stops being
// believed. Values are clamped to Lead, the most that is ever waited.
// waits says the device waits for everyone, which holds from then on; each
// call of a device that waits is its check-in. Only a member device of one
// still open is believed, so a stranger's call stores nothing.
func (s *WatchTogetherService) Report(id, deviceID uid.ID, rttMs, floorMs *int64, waits bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	w, err := s.repo.Get(id)
	if err != nil || w.EndedAt != nil {
		return
	}
	if ms, err := s.repo.Members(id); err != nil || !slices.ContainsFunc(ms, func(m *together.Member) bool { return m.DeviceID == deviceID }) {
		return
	}
	s.checkIn(id, deviceID, waits)
	need := Lead
	if rttMs != nil {
		need = min(Lead, max(time.Duration(max(0, *rttMs))*time.Millisecond+LinkMargin, MinLead))
		if floorMs != nil {
			need = min(Lead, max(need, time.Duration(max(0, *floorMs))*time.Millisecond))
		}
	}
	if s.needs[id] == nil {
		s.needs[id] = map[uid.ID]time.Duration{}
	}
	s.needs[id][deviceID] = need
}

// checkIn records a check-in of a device that waits, or that says it
// does. Callers hold mu.
func (s *WatchTogetherService) checkIn(id, deviceID uid.ID, waits bool) {
	if _, ok := s.waits[id][deviceID]; !ok && !waits {
		return
	}
	if s.waits[id] == nil {
		s.waits[id] = map[uid.ID]time.Time{}
	}
	s.waits[id][deviceID] = s.now()
}

// held is the hold in progress on v as of v.At, nil with none.
// Callers hold mu.
func (s *WatchTogetherService) held(v Shared) *HoldState {
	h := s.holds[v.W.ID]
	if h == nil {
		return nil
	}
	out := &HoldState{ID: h.id, PositionMs: h.positionMs}
	for _, m := range v.Members {
		seen, waits := s.waits[v.W.ID][m.DeviceID]
		status := Ready
		switch {
		case !waits && !v.Present(m), waits && v.At.Sub(seen) >= Present:
			continue
		case !waits:
		case v.At.Sub(seen) >= Unresponsive:
			status = NotResponding
		default:
			status = cmp.Or(h.status[m.DeviceID], Opening)
		}
		out.Devices = append(out.Devices, HoldDevice{m, status})
	}
	return out
}

// settleHold starts v playing if its hold has every device ready, else
// sets v.Hold; by is the profile whose action it is. Callers hold mu.
func (s *WatchTogetherService) settleHold(v *Shared, by *uid.ID) error {
	v.Hold = s.held(*v)
	if v.Hold == nil || v.W.EndedAt != nil {
		return nil
	}
	for _, d := range v.Hold.Devices {
		if d.Status != Ready {
			return nil
		}
	}
	w := v.W
	delete(s.holds, w.ID)
	v.Hold = nil
	w.Playing, w.PositionAt, w.PausedBy = true, v.At.Add(s.lead(*v)), nil
	if w.StartedAt == nil {
		w.StartedAt = &v.At
	}
	w.Version++
	logstore.Msg(fmt.Sprintf("Watch together starts at %s, everyone ready", time.Duration(w.PositionMs)*time.Millisecond)).
		Info(logstore.Log("playback"), "watch_together_id", w.ID, "item_id", w.ItemID)
	return s.save(w, by)
}

// hold pauses everyone on positionMs until every device that waits is
// ready, when any does; it reports whether it held. Callers hold mu and
// save v.W.
func (s *WatchTogetherService) hold(v *Shared, positionMs int64) bool {
	waiting := false
	for _, m := range v.Members {
		if seen, ok := s.waits[v.W.ID][m.DeviceID]; ok && v.At.Sub(seen) < Present {
			waiting = true
		}
	}
	if !waiting {
		return false
	}
	s.holds[v.W.ID] = &hold{id: uid.New(), positionMs: positionMs, status: map[uid.ID]string{}}
	w := v.W
	w.Playing, w.PositionMs, w.PositionAt, w.PausedBy = false, positionMs, v.At, nil
	w.Version++
	v.Hold = s.held(*v)
	logstore.Msg(fmt.Sprintf("Watch together waits for everyone at %s", time.Duration(positionMs)*time.Millisecond)).
		Info(logstore.Log("playback"), "watch_together_id", w.ID, "item_id", w.ItemID)
	return true
}

// lead is how far ahead an action takes effect: what the slowest present
// member needs. Callers hold mu.
func (s *WatchTogetherService) lead(v Shared) time.Duration {
	lead := MinLead
	for _, m := range v.Members {
		if !v.Present(m) {
			continue
		}
		need, ok := s.needs[v.W.ID][m.DeviceID]
		if !ok {
			need = Lead
		}
		lead = max(lead, need)
	}
	return lead
}

// next is closed on w's next change. Callers hold mu.
func (s *WatchTogetherService) next(id uid.ID) <-chan struct{} {
	ch, ok := s.changed[id]
	if !ok {
		ch = make(chan struct{})
		s.changed[id] = ch
	}
	return ch
}

// Shared is a Watch together as of At, with its members, the earliest to
// join first.
type Shared struct {
	W       *together.Together
	Members []*together.Member
	At      time.Time
	// Hold is the hold in progress, nil with none; set by the calls that
	// answer members.
	Hold *HoldState
}

// A Watch together's status, as Status reports it.
const (
	Waiting = "waiting"
	Joined  = "joined"
	Ended   = "ended"
)

// Status is Ended, Joined with two or more members, or Waiting with one.
func (v Shared) Status() string {
	switch {
	case v.W.EndedAt != nil:
		return Ended
	case len(v.Members) > 1:
		return Joined
	}
	return Waiting
}

// accountIDs is each member's profile, a profile on two devices twice.
func (v Shared) accountIDs() []uid.ID {
	out := make([]uid.ID, 0, len(v.Members))
	for _, m := range v.Members {
		out = append(out, m.AccountID)
	}
	return out
}

// Member is the given profile's membership, if any.
func (v Shared) Member(accountID uid.ID) *together.Member {
	return v.member(func(m *together.Member) bool { return m.AccountID == accountID })
}

func (v Shared) member(match func(*together.Member) bool) *together.Member {
	for _, m := range v.Members {
		if match(m) {
			return m
		}
	}
	return nil
}

// PositionMs is the shared position at At, or where it stood when it ended.
func (v Shared) PositionMs() int64 {
	if v.W.EndedAt != nil && v.W.EndedAt.Before(v.At) {
		return v.W.SharedAt(*v.W.EndedAt)
	}
	return v.W.SharedAt(v.At)
}

// Present reports a member polled within Present of At.
func (v Shared) Present(m *together.Member) bool { return v.At.Sub(m.LastSeenAt) < Present }

func (s *WatchTogetherService) now() time.Time { return db.Instant(s.Now()) }

// load reads one Watch together the profile finds and
// ends it if its members went quiet; one it does not find is not found, nor
// is one on a title the audience may not see, which that audience then
// leaves if a member of it.
func (s *WatchTogetherService) load(accountID, id uid.ID, a item.Audience, now time.Time) (Shared, error) {
	w, err := s.repo.Get(id)
	if err != nil {
		return Shared{}, err
	}
	ms, err := s.repo.Members(w.ID)
	if err != nil {
		return Shared{}, err
	}
	if ok, err := FindsTogether(s.accounts, accountID, Shared{Members: ms}.accountIDs()); err != nil || !ok {
		return Shared{}, cmp.Or(err, db.ErrNotFound)
	}
	v, err := s.settle(w, now)
	if err != nil {
		return v, err
	}
	if ok, err := s.items.Visible(w.ItemID, a); err != nil || ok {
		return v, err
	}
	if a.AccountID != nil && v.Member(*a.AccountID) != nil && w.EndedAt == nil {
		if err := s.drop(&v, now, func(m *together.Member) bool { return m.AccountID == *a.AccountID }); err != nil {
			return Shared{}, err
		}
	}
	return Shared{}, db.ErrNotFound
}

func (s *WatchTogetherService) settle(w *together.Together, now time.Time) (Shared, error) {
	ms, err := s.repo.Members(w.ID)
	v := Shared{W: w, Members: ms, At: now}
	if err != nil || w.EndedAt != nil {
		return v, err
	}
	last := w.OpenedAt
	for _, m := range ms {
		if m.LastSeenAt.After(last) {
			last = m.LastSeenAt
		}
	}
	if quiet := last.Add(QuietEnd); !now.Before(quiet) {
		return v, s.end(v, quiet, nil, nil)
	}
	return v, nil
}

// end stops v for every member at at; by is the member who ended it, nil
// when nobody did, and actor the profile whose action it is.
func (s *WatchTogetherService) end(v Shared, at time.Time, by, actor *uid.ID) error {
	w := v.W
	w.EndedAt, w.EndedBy = &at, by
	w.Version++
	delete(s.needs, w.ID)
	delete(s.waits, w.ID)
	delete(s.holds, w.ID)
	if err := s.save(w, actor); err != nil {
		return err
	}
	s.announce(v, live.Ended, nil)
	if by != nil {
		logstore.Msg("Watch together ended by ", logstore.Profile.Of(*by, s.name(*by))).
			Info(logstore.Log("playback"), "watch_together_id", w.ID, "item_id", w.ItemID)
	} else {
		logstore.Msg("Watch together ended").Info(logstore.Log("playback"), "watch_together_id", w.ID, "item_id", w.ItemID)
	}
	return nil
}

// drop takes the members gone picks out of v. The rest go on in sync; with
// none left it ends with its members kept, as when ended for all, so those
// who were in it still find it ended.
func (s *WatchTogetherService) drop(v *Shared, now time.Time, gone func(*together.Member) bool) error {
	rest := slices.DeleteFunc(slices.Clone(v.Members), gone)
	if len(rest) == len(v.Members) {
		return nil
	}
	// gone picks one device or one profile's, so one profile leaves.
	by := new(v.Members[slices.IndexFunc(v.Members, gone)].AccountID)
	for _, m := range v.Members {
		if !gone(m) {
			continue
		}
		if len(rest) > 0 {
			if err := s.repo.RemoveMember(v.W.ID, m.DeviceID); err != nil {
				return err
			}
			delete(s.needs[v.W.ID], m.DeviceID)
			delete(s.waits[v.W.ID], m.DeviceID)
		}
		s.logged(*v, m.AccountID, "left Watch together", "device_id", m.DeviceID)
	}
	if len(rest) == 0 {
		return s.end(*v, now, nil, by)
	}
	v.Members = rest
	v.W.Version++
	if err := s.save(v.W, by); err != nil {
		return err
	}
	s.announce(*v, live.Left, nil)
	return s.settleHold(v, by)
}

// leaveAll takes the members gone picks out of every open Watch together in
// list but keep.
func (s *WatchTogetherService) leaveAll(list []*together.Together, err error, keep func(*together.Together) bool, gone func(*together.Member) bool, now time.Time) error {
	if err != nil {
		return err
	}
	for _, w := range list {
		if keep(w) {
			continue
		}
		if v, err := s.settle(w, now); err != nil {
			return err
		} else if v.W.EndedAt == nil {
			if err := s.drop(&v, now, gone); err != nil {
				return err
			}
		}
	}
	return nil
}

func ofAccount(id uid.ID) func(*together.Member) bool {
	return func(m *together.Member) bool { return m.AccountID == id }
}

// Open starts a Watch together on an item with host as its first member,
// paused at positionMs; the profile leaves any other it is in. fromSessionID, when not nil,
// is the playback session whose device is asked to join it at once.
func (s *WatchTogetherService) Open(householdID, itemID uid.ID, host together.Member, positionMs int64, fromSessionID *uid.ID) (Shared, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	list, err := s.repo.ForAccount(host.AccountID)
	if err := s.leaveAll(list, err, func(*together.Together) bool { return false }, ofAccount(host.AccountID), now); err != nil {
		return Shared{}, err
	}
	w := &together.Together{HouseholdID: householdID, ItemID: itemID, PositionMs: positionMs, PositionAt: now, OpenedAt: now}
	host.JoinedAt, host.LastSeenAt = now, now
	if err := s.repo.Create(w, &host); err != nil {
		return Shared{}, err
	}
	v := Shared{W: w, Members: []*together.Member{&host}, At: now}
	s.announce(v, live.Opened, fromSessionID)
	s.logged(v, host.AccountID, "opened Watch together", "device_id", host.DeviceID)
	return v, nil
}

// List is the open Watch togethers the profile finds,
// on an item (nil for any), newest first, on the titles the audience may
// see.
func (s *WatchTogetherService) List(accountID uid.ID, itemID *uid.ID, a item.Audience) ([]Shared, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	list, err := s.repo.Open(nil, itemID)
	if err != nil {
		return nil, err
	}
	var out []Shared
	for _, w := range list {
		ms, err := s.repo.Members(w.ID)
		if err != nil {
			return nil, err
		}
		if ok, err := FindsTogether(s.accounts, accountID, Shared{Members: ms}.accountIDs()); err != nil {
			return nil, err
		} else if !ok {
			continue
		}
		v, err := s.settle(w, now)
		if err != nil {
			return nil, err
		}
		if v.Status() == Ended {
			continue
		}
		v.Hold = s.held(v)
		if ok, err := s.items.Visible(w.ItemID, a); err != nil {
			return nil, err
		} else if ok {
			out = append(out, v)
		}
	}
	return out, nil
}

// Poll reads one Watch together, marking the profile present if a member.
func (s *WatchTogetherService) Poll(accountID, id uid.ID, a item.Audience) (Shared, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.poll(accountID, id, a)
}

func (s *WatchTogetherService) poll(accountID, id uid.ID, a item.Audience) (Shared, error) {
	now := s.now()
	v, err := s.load(accountID, id, a, now)
	if m := v.Member(accountID); err == nil && m != nil && v.W.EndedAt == nil {
		m.LastSeenAt = now
		err = s.repo.Touch(id, accountID, now)
	}
	if err == nil {
		err = s.settleHold(&v, nil)
	}
	return v, err
}

// Wait is Poll held until the version passes after, it ends, or Hold runs
// out, whichever is first; the answer is as of when it returns.
func (s *WatchTogetherService) Wait(ctx context.Context, accountID, id uid.ID, after int, a item.Audience) (Shared, error) {
	timeout := time.NewTimer(s.Hold)
	defer timeout.Stop()
	for first := true; ; first = false {
		s.mu.Lock()
		v, err := s.poll(accountID, id, a)
		if err != nil || v.W.Version > after || v.W.EndedAt != nil {
			s.mu.Unlock()
			return v, err
		}
		if first && v.Hold != nil {
			timeout.Reset(s.CheckIn)
		}
		next := s.next(id)
		s.mu.Unlock()
		select {
		case <-next:
		case <-timeout.C:
			return s.Poll(accountID, id, a)
		case <-ctx.Done():
			return v, ctx.Err()
		}
	}
}

// Join adds guest as a member on its device; the profile leaves any other
// Watch together it is in. A device that waits for everyone and joins one
// that plays catches up on its own: the others play on, and only holds
// that start later wait for it.
func (s *WatchTogetherService) Join(id uid.ID, guest together.Member, a item.Audience, waits bool) (Shared, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	v, err := s.load(guest.AccountID, id, a, now)
	switch {
	case err != nil:
		return v, err
	// A member's other devices may join: one profile on two is two members.
	// shortcut: presence and who paused stay per profile, so such members share them; key them by device if that shows.
	case slices.ContainsFunc(v.Members, func(m *together.Member) bool { return m.DeviceID == guest.DeviceID }):
		return v, conflict("this device has already joined")
	case v.Status() == Ended:
		return v, conflict("it has ended")
	}
	list, err := s.repo.ForAccount(guest.AccountID)
	if err := s.leaveAll(list, err, func(w *together.Together) bool { return w.ID == id }, ofAccount(guest.AccountID), now); err != nil {
		return v, err
	}
	guest.WatchTogetherID, guest.JoinedAt, guest.LastSeenAt = id, now, now
	if err := s.repo.AddMember(&guest); err != nil {
		if errors.Is(err, db.ErrConflict) {
			return v, conflict("this device has already joined")
		}
		return v, err
	}
	v.Members = append(v.Members, &guest)
	v.W.Version++
	s.checkIn(id, guest.DeviceID, waits)
	if err := s.save(v.W, new(guest.AccountID)); err != nil {
		return v, err
	}
	s.announce(v, live.Joined, nil)
	s.logged(v, guest.AccountID, "joined Watch together", "device_id", guest.DeviceID)
	return v, s.settleHold(&v, new(guest.AccountID))
}

// SetState applies a member's play, pause or seek to every member at one
// instant, a lead away; the first play starts it. A seek while playing lands where the seeker will be by then; a
// play or pause holds the sender's position. A change that matches the
// shared state within Drift, as when two press pause, is the same state
// and changes nothing, so the first pause keeps who paused. With a device
// that waits for everyone, a play holds instead; during a hold a play at
// its position changes nothing.
func (s *WatchTogetherService) SetState(accountID, id uid.ID, playing bool, positionMs int64, a item.Audience) (Shared, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	v, err := s.load(accountID, id, a, now)
	switch {
	case err != nil:
		return v, err
	case v.Member(accountID) == nil:
		return v, ErrNotMember
	case v.Status() == Ended:
		return v, conflict("it has ended")
	}
	v.Member(accountID).LastSeenAt = now
	if err := s.repo.Touch(id, accountID, now); err != nil {
		return v, err
	}
	w := v.W
	h := s.holds[id]
	if h != nil {
		if off := h.positionMs - positionMs; playing && max(off, -off) <= Drift.Milliseconds() {
			return v, s.settleHold(&v, new(accountID))
		}
		// Any other action ends this hold: a pause, as a press of play or
		// pause is, cancels the start; a play elsewhere is a seek, held again.
		delete(s.holds, id)
		if !playing {
			w.Playing, w.PositionMs, w.PositionAt, w.PausedBy = false, positionMs, now.Add(s.lead(v)), new(accountID)
			w.Version++
			s.logged(v, accountID, fmt.Sprintf("paused Watch together at %s, before everyone was ready", time.Duration(positionMs)*time.Millisecond))
			return v, s.save(w, new(accountID))
		}
	} else if off := w.SharedAt(now) - positionMs; playing == w.Playing && max(off, -off) <= Drift.Milliseconds() {
		return v, nil
	}
	what := "seeked Watch together to"
	switch {
	case playing && !w.Playing && h == nil:
		what = "played Watch together at"
	case !playing && w.Playing:
		what = "paused Watch together at"
	}
	what = fmt.Sprintf("%s %s", what, time.Duration(positionMs)*time.Millisecond)
	if playing && s.hold(&v, positionMs) {
		s.logged(v, accountID, what)
		return v, s.save(w, new(accountID))
	}
	switch {
	case playing:
		w.PausedBy = nil
	case w.Playing:
		w.PausedBy = new(accountID)
	}
	lead := s.lead(v)
	s.logged(v, accountID, what, "lead_ms", lead.Milliseconds())
	at := now.Add(lead)
	if w.Playing && playing {
		positionMs += at.Sub(now).Milliseconds()
	}
	w.Playing, w.PositionMs, w.PositionAt = playing, positionMs, at
	if playing && w.StartedAt == nil {
		w.StartedAt = &now
	}
	w.Version++
	return v, s.save(w, new(accountID))
}

// Ready records a member device's status in the hold holdID, which checks
// it in and says it waits for everyone; a status for a hold no longer in
// progress changes nothing. The last device to be ready starts everyone.
func (s *WatchTogetherService) Ready(accountID, deviceID, id, holdID uid.ID, status string, a item.Audience) (Shared, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v, err := s.poll(accountID, id, a)
	switch {
	case err != nil:
		return v, err
	case v.member(func(m *together.Member) bool { return m.DeviceID == deviceID && m.AccountID == accountID }) == nil:
		return v, ErrNotMember
	case v.Status() == Ended:
		return v, conflict("it has ended")
	}
	s.checkIn(id, deviceID, true)
	if h := s.holds[id]; h != nil && h.id == holdID && h.status[deviceID] != status {
		h.status[deviceID] = status
		v.W.Version++
		if err := s.save(v.W, new(accountID)); err != nil {
			return v, err
		}
	}
	return v, s.settleHold(&v, new(accountID))
}

// Leave takes the profile's member on a device out of a Watch together,
// which goes on for the rest, or with all ends it for every member; leaving
// one that has ended is done.
func (s *WatchTogetherService) Leave(accountID, deviceID, id uid.ID, all bool, a item.Audience) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	v, err := s.load(accountID, id, a, now)
	switch {
	case err != nil:
		return err
	case v.Member(accountID) == nil:
		return ErrNotMember
	case v.W.EndedAt != nil:
		return nil
	case all:
		return s.end(v, now, &accountID, &accountID)
	}
	return s.drop(&v, now, func(m *together.Member) bool { return m.DeviceID == deviceID })
}

// LeaveDevice takes the device out of the open Watch togethers it is in,
// except those on keepItemID (nil keeps none): a device that plays another
// title, or signs out, has left.
func (s *WatchTogetherService) LeaveDevice(deviceID uid.ID, keepItemID *uid.ID) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	list, err := s.repo.ForDevice(deviceID)
	return s.leaveAll(list, err, func(w *together.Together) bool { return keepItemID != nil && w.ItemID == *keepItemID },
		func(m *together.Member) bool { return m.DeviceID == deviceID }, s.now())
}

// Watching lists the open Watch togethers any of accountIDs is a member
// of. Deleting those accounts takes their member rows with them; Departed
// then settles these.
func (s *WatchTogetherService) Watching(accountIDs []uid.ID) ([]uid.ID, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []uid.ID
	for _, id := range accountIDs {
		list, err := s.repo.ForAccount(id)
		if err != nil {
			return nil, err
		}
		for _, w := range list {
			if !slices.Contains(out, w.ID) {
				out = append(out, w.ID)
			}
		}
	}
	return out, nil
}

// Departed settles each Watch together in ids, from Watching, once a
// committed deletion took some members' accounts and their member rows:
// one left with nobody ends; the rest move to a new version and tell their
// remaining members of the leave. It names no one as the editor, as those
// who left no longer exist.
func (s *WatchTogetherService) Departed(ids []uid.ID) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	for _, id := range ids {
		w, err := s.repo.Get(id)
		if errors.Is(err, db.ErrNotFound) {
			continue
		}
		if err != nil {
			return err
		}
		v, err := s.settle(w, now)
		if err != nil {
			return err
		}
		if v.W.EndedAt != nil {
			continue
		}
		if len(v.Members) == 0 {
			if err := s.end(v, now, nil, nil); err != nil {
				return err
			}
			continue
		}
		member := func(d uid.ID) bool {
			return slices.ContainsFunc(v.Members, func(m *together.Member) bool { return m.DeviceID == d })
		}
		maps.DeleteFunc(s.needs[id], func(d uid.ID, _ time.Duration) bool { return !member(d) })
		maps.DeleteFunc(s.waits[id], func(d uid.ID, _ time.Time) bool { return !member(d) })
		v.W.Version++
		if err := s.save(v.W, nil); err != nil {
			return err
		}
		s.announce(v, live.Left, nil)
		logstore.Msg("Deleted profiles left Watch together").Info(logstore.Log("playback"), "watch_together_id", w.ID, "item_id", w.ItemID)
		if err := s.settleHold(&v, nil); err != nil {
			return err
		}
	}
	return nil
}

// LeaveAccount takes a profile out of the open Watch togethers it is in: a
// revoked account has left on every device. A deleted one goes through
// Watching and Departed instead.
func (s *WatchTogetherService) LeaveAccount(accountID uid.ID) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	list, err := s.repo.ForAccount(accountID)
	return s.leaveAll(list, err, func(*together.Together) bool { return false }, ofAccount(accountID), s.now())
}
