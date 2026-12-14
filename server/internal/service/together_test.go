package service_test

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/dbtest"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/seed"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/device"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/household"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/library"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/live"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/together"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// joinedPair is a Watch together two adults have joined, on a clock that
// stands at now until moved.
type joinedPair struct {
	s           *service.WatchTogetherService
	id          uid.ID
	host, guest together.Member
	// third is a profile of the household that has not joined.
	third together.Member
	now   *time.Time
	d     *sql.DB
}

func newJoinedPair(t *testing.T, start time.Time) joinedPair {
	t.Helper()
	d := dbtest.Open(t)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	// Joined adults of one household, so each sees the others.
	helga := &account.Account{Kind: account.Adult, Email: "h@example.test", Name: "Helga", PasswordHash: "x"}
	must(account.New(d).Create(helga, nil))
	h := &household.Household{Name: "Home", AdultID: helga.ID}
	must(household.New(d).Create(h, nil))
	helga.HouseholdID = &h.ID
	must(account.New(d).Update(helga, nil))
	joan := &account.Account{Kind: account.Adult, Email: "j@example.test", Name: "Joan", HouseholdID: &h.ID, PasswordHash: "x"}
	must(account.New(d).Create(joan, nil))
	wren := &account.Account{Kind: account.Adult, Email: "w@example.test", Name: "Wren", HouseholdID: &h.ID, PasswordHash: "x"}
	must(account.New(d).Create(wren, nil))
	var members []together.Member
	for i, a := range []*account.Account{helga, joan, wren} {
		dev := &device.Device{TokenHash: "t" + a.Email, Name: []string{"TV", "Mac", "Phone"}[i], Platform: "tvos", AccountID: a.ID, HouseholdID: h.ID}
		must(device.New(d).Create(dev))
		members = append(members, together.Member{AccountID: a.ID, DeviceID: dev.ID})
	}
	movie := seed.Movie(t, d, seed.Library(t, d, library.Movies).ID, "Dune")

	s := service.NewWatchTogetherService(together.New(d), item.New(d), account.New(d))
	now := start
	s.Now = func() time.Time { return now }
	v, err := s.Open(h.ID, movie.ID, members[0], 0, nil)
	must(err)
	_, err = s.Join(v.W.ID, members[1], item.Audience{}, false)
	must(err)
	return joinedPair{s, v.W.ID, members[0], members[1], members[2], &now, d}
}

// report is one poll by who, carrying a round trip and a floor, or nothing.
func (p joinedPair) report(r [2]*int64, who together.Member) {
	p.s.Report(p.id, who.DeviceID, r[0], r[1], false)
	if _, err := p.s.Poll(who.AccountID, p.id, item.Audience{}); err != nil {
		panic(err)
	}
}

func (p joinedPair) set(t *testing.T, who together.Member, playing bool, pos int64) service.Shared {
	t.Helper()
	v, err := p.s.SetState(who.AccountID, p.id, playing, pos, item.Audience{})
	if err != nil {
		t.Fatal(err)
	}
	return v
}

// Every action takes effect on both at one instant, a lead after it was
// sent, with no rounding to a whole second. Members that report nothing
// need the full second.
func TestWatchTogetherSchedulesActionsALeadAway(t *testing.T) {
	start := time.Date(2026, 11, 17, 20, 0, 0, 300_000_000, time.UTC)
	p := newJoinedPair(t, start)

	v := p.set(t, p.guest, true, 5_000)
	if want := start.Add(service.Lead); !v.W.PositionAt.Equal(want) || !v.W.Playing || v.W.PositionMs != 5_000 {
		t.Fatalf("play from paused starts at %v, there: %+v", want, v.W)
	}
	if v.PositionMs() != 5_000 {
		t.Fatalf("held until it starts: %d", v.PositionMs())
	}

	*p.now = start.Add(10*time.Second + 250*time.Millisecond)
	v = p.set(t, p.host, true, 60_000)
	at := p.now.Add(service.Lead)
	if !v.W.PositionAt.Equal(at) || v.W.PositionMs != 60_000+service.Lead.Milliseconds() {
		t.Fatalf("a seek while playing lands where the seeker will be: %+v", v.W)
	}
	if got := v.W.SharedAt(at); got != 60_000+service.Lead.Milliseconds() {
		t.Fatalf("both are at the seeker's position at the instant: %d", got)
	}

	*p.now = start.Add(20 * time.Second)
	v = p.set(t, p.host, false, 70_000)
	if !v.W.PositionAt.Equal(p.now.Add(service.Lead)) || v.W.Playing || v.W.PositionMs != 70_000 {
		t.Fatalf("a pause holds where the pauser stopped: %+v", v.W)
	}
}

func ms(n int64) *int64 { return &n }

// The lead is what the slowest present member needs: its round trip and a
// margin, never below its platform floor, never below the server's least,
// never above a second; a member that reports no round trip needs the
// second.
func TestWatchTogetherLeadFollowsThePresentMembers(t *testing.T) {
	start := time.Date(2026, 11, 17, 20, 0, 0, 0, time.UTC)
	cases := []struct {
		name        string
		host, guest [2]*int64 // round trip, floor
		want        time.Duration
	}{
		{"neither reports", [2]*int64{}, [2]*int64{}, service.Lead},
		{"both close", [2]*int64{ms(20)}, [2]*int64{ms(30)}, service.MinLead},
		{"one reports", [2]*int64{ms(20)}, [2]*int64{}, service.Lead},
		{"one slow", [2]*int64{ms(20)}, [2]*int64{ms(400)}, 400*time.Millisecond + service.LinkMargin},
		{"too slow", [2]*int64{ms(20)}, [2]*int64{ms(5_000)}, service.Lead},
		{"a platform floor", [2]*int64{ms(20)}, [2]*int64{ms(20), ms(800)}, 800 * time.Millisecond},
		{"a floor above the second", [2]*int64{ms(20)}, [2]*int64{ms(20), ms(9_000)}, service.Lead},
		{"a floor with no round trip", [2]*int64{ms(20)}, [2]*int64{nil, ms(500)}, service.Lead},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			p := newJoinedPair(t, start)
			p.report(c.host, p.host)
			p.report(c.guest, p.guest)
			if v := p.set(t, p.guest, true, 0); v.W.PositionAt.Sub(*p.now) != c.want {
				t.Fatalf("lead %v, want %v", v.W.PositionAt.Sub(*p.now), c.want)
			}
		})
	}
}

// A member silent for longer than Present is not waited for; one that
// reports again is, and so is one whose report is dropped by a poll
// reporting nothing, as an older client's is.
func TestWatchTogetherLeadIgnoresAbsentMembersAndForgetsReports(t *testing.T) {
	p := newJoinedPair(t, time.Date(2026, 11, 17, 20, 0, 0, 0, time.UTC))
	p.report([2]*int64{ms(20)}, p.host)
	p.report([2]*int64{ms(20)}, p.guest)
	*p.now = p.now.Add(10 * time.Second)
	p.report([2]*int64{ms(900)}, p.guest)
	*p.now = p.now.Add(service.Present - time.Second)
	p.report([2]*int64{ms(20)}, p.host)
	*p.now = p.now.Add(2 * time.Second)
	p.report([2]*int64{ms(20)}, p.host)
	if v := p.set(t, p.host, true, 0); v.W.PositionAt.Sub(*p.now) != service.MinLead {
		t.Fatalf("the silent slow member is not waited for: %v", v.W.PositionAt.Sub(*p.now))
	}
	p.report([2]*int64{}, p.guest)
	if v := p.set(t, p.host, false, 0); v.W.PositionAt.Sub(*p.now) != service.Lead {
		t.Fatalf("a poll that reports nothing needs the second: %v", v.W.PositionAt.Sub(*p.now))
	}
}

func TestWatchTogetherVersionsChangesOnly(t *testing.T) {
	start := time.Date(2026, 11, 17, 20, 0, 0, 0, time.UTC)
	p := newJoinedPair(t, start)
	v := p.set(t, p.guest, true, 0)
	if v.W.Version != 3 {
		t.Fatalf("open, join, play: %d", v.W.Version)
	}
	if again := p.set(t, p.host, true, 300); again.W.Version != 3 || !again.W.PositionAt.Equal(v.W.PositionAt) {
		t.Fatalf("both press play: one change, %+v", again.W)
	}
	*p.now = start.Add(10 * time.Second)
	if v := p.set(t, p.host, true, 9_600); v.W.Version != 4 {
		t.Fatalf("a seek of 600 ms is a change: %+v", v.W)
	}
}

// A member waiting with the version it has hears the next change at once,
// and otherwise the same state when the hold runs out.
func TestWatchTogetherWaitWakesOnChange(t *testing.T) {
	p := newJoinedPair(t, time.Date(2026, 11, 17, 20, 0, 0, 0, time.UTC))
	p.s.Hold = 5 * time.Second
	ctx := context.Background()

	v, err := p.s.Wait(ctx, p.host.AccountID, p.id, 1, item.Audience{})
	if err != nil || v.W.Version != 2 {
		t.Fatalf("an older version answers at once: %+v %v", v.W, err)
	}

	got := make(chan service.Shared)
	began := time.Now()
	go func() {
		v, _ := p.s.Wait(ctx, p.host.AccountID, p.id, 2, item.Audience{})
		got <- v
	}()
	time.Sleep(50 * time.Millisecond)
	p.set(t, p.guest, true, 0)
	select {
	case v := <-got:
		if v.W.Version != 3 || !v.W.Playing || time.Since(began) > time.Second {
			t.Fatalf("woken by the change: %+v after %v", v.W, time.Since(began))
		}
	case <-time.After(3 * time.Second):
		t.Fatal("the change did not wake the waiter")
	}

	p.s.Hold = 100 * time.Millisecond
	if v, err := p.s.Wait(ctx, p.host.AccountID, p.id, 3, item.Audience{}); err != nil || v.W.Version != 3 {
		t.Fatalf("the hold runs out with the same state: %+v %v", v.W, err)
	}

	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := p.s.Wait(cancelled, p.guest.AccountID, p.id, 3, item.Audience{}); !errors.Is(err, context.Canceled) {
		t.Fatalf("a gone caller stops waiting: %v", err)
	}

	p.s.Hold = 5 * time.Second
	go func() {
		v, _ := p.s.Wait(ctx, p.guest.AccountID, p.id, 3, item.Audience{})
		got <- v
	}()
	time.Sleep(50 * time.Millisecond)
	if err := p.s.Leave(p.host.AccountID, p.host.DeviceID, p.id, true, item.Audience{}); err != nil {
		t.Fatal(err)
	}
	if v := <-got; v.Status() != "ended" {
		t.Fatalf("leaving wakes the other: %+v", v.W)
	}
}

// Waiting on one that has ended, or on one that is not there, answers at
// once and leaves nothing to wake.
func TestWatchTogetherWaitOnAnEndedOrUnknownOneKeepsNothing(t *testing.T) {
	p := newJoinedPair(t, time.Date(2026, 11, 17, 20, 0, 0, 0, time.UTC))
	if err := p.s.Leave(p.host.AccountID, p.host.DeviceID, p.id, true, item.Audience{}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []uid.ID{p.id, uid.New()} {
		_, _ = p.s.Wait(context.Background(), p.guest.AccountID, id, 9, item.Audience{})
	}
	if n := p.s.Waited(); n != 0 {
		t.Fatalf("%d left to wake", n)
	}
}

// Any number join, before it plays or after. One who leaves takes only
// their own device out; ending it for all, or the last one leaving, ends it.
func TestWatchTogetherIsALobbyOfAnyNumber(t *testing.T) {
	p := newJoinedPair(t, time.Date(2026, 11, 17, 20, 0, 0, 0, time.UTC))
	none := item.Audience{}
	poll := func() service.Shared {
		t.Helper()
		v, err := p.s.Poll(p.host.AccountID, p.id, none)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	if v := poll(); v.W.StartedAt != nil || v.Status() != "joined" {
		t.Fatalf("a lobby of two: %+v", v.W)
	}
	if v := p.set(t, p.guest, true, 0); v.W.StartedAt == nil {
		t.Fatal("the first play starts it")
	}
	v, err := p.s.Join(p.id, p.third, none, false)
	if err != nil || len(v.Members) != 3 || v.Members[2].DeviceID != p.third.DeviceID {
		t.Fatalf("a third joins one that plays: %+v %v", v.Members, err)
	}
	if _, err := p.s.Join(p.id, p.third, none, false); !errors.Is(err, service.ErrTogetherConflict) {
		t.Fatalf("a device twice: %v", err)
	}
	before := v.W.Version
	if err := p.s.Leave(p.guest.AccountID, p.guest.DeviceID, p.id, false, none); err != nil {
		t.Fatal(err)
	}
	if v = poll(); v.W.EndedAt != nil || len(v.Members) != 2 || v.Member(p.guest.AccountID) != nil || v.W.Version != before+1 || !v.W.Playing {
		t.Fatalf("one left, the rest play on: %+v %+v", v.W, v.Members)
	}
	if _, err := p.s.SetState(p.guest.AccountID, p.id, false, 0, none); !errors.Is(err, service.ErrNotMember) {
		t.Fatalf("one who left acts: %v", err)
	}
	if err := p.s.Leave(p.third.AccountID, p.third.DeviceID, p.id, true, none); err != nil {
		t.Fatal(err)
	}
	if v = poll(); v.Status() != "ended" || v.W.EndedBy == nil || *v.W.EndedBy != p.third.AccountID {
		t.Fatalf("ended for all: %+v", v.W)
	}
}

// One profile alone may play, and the last member to leave ends it with
// nobody named.
func TestWatchTogetherOfOne(t *testing.T) {
	p := newJoinedPair(t, time.Date(2026, 11, 17, 20, 0, 0, 0, time.UTC))
	none := item.Audience{}
	if err := p.s.Leave(p.guest.AccountID, p.guest.DeviceID, p.id, false, none); err != nil {
		t.Fatal(err)
	}
	if v := p.set(t, p.host, true, 5000); !v.W.Playing || v.Status() != "waiting" {
		t.Fatalf("alone: %+v", v.W)
	}
	for range 12 {
		*p.now = p.now.Add(30 * time.Second)
		if v, err := p.s.Poll(p.host.AccountID, p.id, none); err != nil || v.W.EndedAt != nil {
			t.Fatalf("no window ends one whose member still polls: %+v %v", v.W, err)
		}
	}
	if err := p.s.Leave(p.host.AccountID, p.host.DeviceID, p.id, false, none); err != nil {
		t.Fatal(err)
	}
	v, err := p.s.Poll(p.third.AccountID, p.id, none)
	if err != nil || v.Status() != "ended" || v.W.EndedBy != nil {
		t.Fatalf("the last one left: %+v %v", v.W, err)
	}
}

// Every open, join, play, pause, seek, leave and end is logged, naming the
// profile, so a Watch together gone wrong can be followed afterwards.
func TestWatchTogetherLogsEachAction(t *testing.T) {
	logs := captureLogs(t)
	start := time.Date(2026, 12, 10, 21, 0, 0, 0, time.UTC)
	p := newJoinedPair(t, start)
	p.set(t, p.guest, true, 5_000)
	*p.now = start.Add(10 * time.Second)
	p.set(t, p.host, true, 60_000)
	*p.now = start.Add(20 * time.Second)
	p.set(t, p.host, false, 70_000)
	p.set(t, p.guest, false, 90_000)
	if err := p.s.Leave(p.guest.AccountID, p.guest.DeviceID, p.id, false, item.Audience{}); err != nil {
		t.Fatal(err)
	}
	if err := p.s.Leave(p.host.AccountID, p.host.DeviceID, p.id, true, item.Audience{}); err != nil {
		t.Fatal(err)
	}
	for _, want := range [][]string{
		{"Helga opened Watch together", "source=playback", "item_id="},
		{"Joan joined Watch together"},
		{"Joan played Watch together at 5s", "lead_ms=1000"},
		{"Helga seeked Watch together to 1m0s"},
		{"Helga paused Watch together at 1m10s"},
		{"Joan seeked Watch together to 1m30s"},
		{"Joan left Watch together"},
		{"Watch together ended by Helga"},
	} {
		if got := logs.with(want...); len(got) != 1 {
			t.Errorf("%q logged %d times", want, len(got))
		}
	}
}

// The opener creates a Watch together, and each profile's join, play, pause,
// leave and end is the last change; a change nobody made names nobody.
func TestWatchTogetherNamesWhoChangedIt(t *testing.T) {
	p := newJoinedPair(t, time.Date(2026, 11, 17, 20, 0, 0, 0, time.UTC))
	none := item.Audience{}
	host, guest, third := p.host.AccountID, p.guest.AccountID, p.third.AccountID
	check := func(step string, modifiedBy *uid.ID) {
		t.Helper()
		v, err := p.s.Poll(third, p.id, none)
		if err != nil {
			t.Fatal(err)
		}
		if v.W.CreatedBy == nil || *v.W.CreatedBy != host {
			t.Errorf("%s: created by %v, want the opener", step, v.W.CreatedBy)
		}
		if got := v.W.ModifiedBy; (got == nil) != (modifiedBy == nil) || got != nil && *got != *modifiedBy {
			t.Errorf("%s: modified by %v, want %v", step, got, modifiedBy)
		}
	}
	check("joined", &guest)
	p.set(t, p.host, true, 1000)
	check("played", &host)
	*p.now = p.now.Add(time.Second)
	p.set(t, p.guest, false, 2000)
	check("paused", &guest)
	if err := p.s.Leave(guest, p.guest.DeviceID, p.id, false, none); err != nil {
		t.Fatal(err)
	}
	check("left", &guest)
	if err := p.s.Leave(host, p.host.DeviceID, p.id, false, none); err != nil {
		t.Fatal(err)
	}
	check("last left", &host)

	q := newJoinedPair(t, time.Date(2026, 11, 17, 20, 0, 0, 0, time.UTC))
	if err := q.s.Leave(q.guest.AccountID, q.guest.DeviceID, q.id, true, none); err != nil {
		t.Fatal(err)
	}
	if v, err := q.s.Poll(q.third.AccountID, q.id, none); err != nil || v.W.ModifiedBy == nil || *v.W.ModifiedBy != q.guest.AccountID {
		t.Fatalf("ended for all: %+v %v", v.W, err)
	}

	r := newJoinedPair(t, time.Date(2026, 11, 17, 20, 0, 0, 0, time.UTC))
	*r.now = r.now.Add(service.QuietEnd)
	if v, err := r.s.Poll(r.third.AccountID, r.id, none); err != nil || v.Status() != "ended" || v.W.ModifiedBy != nil {
		t.Fatalf("ended by silence: %+v %v", v.W, err)
	}
}

// Deleting an account takes its member rows. Watching, taken before, changes
// nothing, so a deletion that fails or never runs leaves the Watch together
// as it was; once one commits, Departed moves the Watch together on and
// tells those who stay.
func TestADeletedMemberDepartsOnlyOnceTheDeletionCommits(t *testing.T) {
	p := newJoinedPair(t, time.Date(2026, 11, 17, 20, 0, 0, 0, time.UTC))
	p.s.Events = live.NewHub(100)
	cursor := p.s.Events.Cursor()
	before, err := together.New(p.d).Get(p.id)
	must(t, err)
	ids, err := p.s.Watching([]uid.ID{p.guest.AccountID})
	must(t, err)
	if len(ids) != 1 || ids[0] != p.id {
		t.Fatalf("watching %v, want %s", ids, p.id)
	}
	// No deletion ran: nothing moved.
	if w, err := together.New(p.d).Get(p.id); err != nil || w.Version != before.Version {
		t.Fatalf("version %d before the deletion, want %d (%v)", w.Version, before.Version, err)
	}
	if es, _, _, _ := p.s.Events.Since(cursor); len(es) != 0 {
		t.Fatalf("told %+v before the deletion", es)
	}
	must(t, account.New(p.d).Delete(p.guest.AccountID))
	must(t, p.s.Departed(ids))
	w, err := together.New(p.d).Get(p.id)
	must(t, err)
	ms, err := together.New(p.d).Members(p.id)
	must(t, err)
	if w.EndedAt != nil || w.Version != before.Version+1 || len(ms) != 1 || ms[0].AccountID != p.host.AccountID || w.ModifiedBy != nil {
		t.Fatalf("after the guest's deletion: %+v, members %+v", w, ms)
	}
	es, _, _, _ := p.s.Events.Since(cursor)
	if len(es) != 1 || es[0].Change != live.Left || len(es[0].MemberIDs) != 1 || es[0].MemberIDs[0] != p.host.AccountID {
		t.Fatalf("told %+v, want the host told of a leave", es)
	}
}

// Deleting every member ends the Watch together.
func TestDeletingEveryMemberEndsTheWatchTogether(t *testing.T) {
	p := newJoinedPair(t, time.Date(2026, 11, 17, 20, 0, 0, 0, time.UTC))
	// The host is the household's adult, whose deletion takes the household
	// and the Watch together with it; leave them out of the deletion.
	must(t, p.s.Leave(p.host.AccountID, p.host.DeviceID, p.id, false, item.Audience{}))
	ids, err := p.s.Watching([]uid.ID{p.guest.AccountID})
	must(t, err)
	must(t, account.New(p.d).Delete(p.guest.AccountID))
	must(t, p.s.Departed(ids))
	if w, err := together.New(p.d).Get(p.id); err != nil || w.EndedAt == nil || w.EndedBy != nil {
		t.Fatalf("with every member deleted: %+v, %v", w, err)
	}
}
