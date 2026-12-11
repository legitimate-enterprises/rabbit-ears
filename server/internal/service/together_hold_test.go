package service_test

import (
	"context"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/together"
)

// waits is one poll by who that says it waits for everyone.
func (p joinedPair) waits(who together.Member) service.Shared {
	p.s.Report(p.id, who.DeviceID, ms(20), nil, true)
	v, err := p.s.Poll(p.household, who.AccountID, p.id, item.Audience{})
	if err != nil {
		panic(err)
	}
	return v
}

func (p joinedPair) ready(t *testing.T, who together.Member, v service.Shared, status string) service.Shared {
	t.Helper()
	if v.Hold == nil {
		t.Fatal("no hold to report on")
	}
	out, err := p.s.Ready(p.household, who.AccountID, who.DeviceID, p.id, v.Hold.ID, status, item.Audience{})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// statuses is each listed device's status, in member order.
func statuses(v service.Shared) []string {
	var out []string
	for _, d := range v.Hold.Devices {
		out = append(out, d.Status)
	}
	return out
}

func same(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// A play holds everyone paused on its position until every device that
// waits is ready; a device that does not wait counts as ready. Then all
// start a lead away.
func TestWatchTogetherHoldStartsWhenEveryoneIsReady(t *testing.T) {
	start := time.Date(2026, 12, 11, 20, 0, 0, 0, time.UTC)
	p := newJoinedPair(t, start)
	p.waits(p.host)
	p.report([2]*int64{ms(20)}, p.guest)

	v := p.set(t, p.guest, true, 5_000)
	if v.Hold == nil || v.W.Playing || v.W.PositionMs != 5_000 || v.W.PausedBy != nil || v.W.StartedAt != nil {
		t.Fatalf("a play with a waiting device holds paused on its position: %+v %+v", v.W, v.Hold)
	}
	if want := []string{service.Opening, service.Ready}; !same(statuses(v), want) {
		t.Fatalf("rows %v, want %v", statuses(v), want)
	}
	version := v.W.Version
	*p.now = start.Add(2 * time.Second)
	v = p.ready(t, p.host, v, service.Buffering)
	if v.W.Version != version+1 || statuses(v)[0] != service.Buffering {
		t.Fatalf("a new status is a change: %d %v", v.W.Version, statuses(v))
	}
	if again := p.ready(t, p.host, v, service.Buffering); again.W.Version != v.W.Version {
		t.Fatal("the same status again is no change")
	}
	*p.now = start.Add(3 * time.Second)
	v = p.ready(t, p.host, v, service.Ready)
	if v.Hold != nil || !v.W.Playing || v.W.PositionMs != 5_000 || !v.W.PositionAt.Equal(p.now.Add(service.MinLead)) || v.W.StartedAt == nil {
		t.Fatalf("all ready, all start a lead away: %+v %+v", v.W, v.Hold)
	}
}

// With no device that waits, a play starts as it always has.
func TestWatchTogetherWithoutWaitingDevicesNeverHolds(t *testing.T) {
	p := newJoinedPair(t, time.Date(2026, 12, 11, 20, 0, 0, 0, time.UTC))
	if v := p.set(t, p.host, true, 0); v.Hold != nil || !v.W.Playing {
		t.Fatalf("%+v %+v", v.W, v.Hold)
	}
}

// A seek while playing holds; a seek while paused does not, and the next
// play does. During a hold a play or pause cancels it, paused, a play at
// its position changes nothing, a seek starts another, and a report on an
// earlier hold is ignored.
func TestWatchTogetherHoldOnSeekResumeAndCancel(t *testing.T) {
	start := time.Date(2026, 12, 11, 20, 0, 0, 0, time.UTC)
	p := newJoinedPair(t, start)
	p.waits(p.host)
	p.waits(p.guest)
	v := p.set(t, p.host, true, 0)
	v = p.ready(t, p.host, v, service.Ready)
	v = p.ready(t, p.guest, v, service.Ready)
	if !v.W.Playing {
		t.Fatal("started")
	}

	*p.now = start.Add(10 * time.Second)
	p.waits(p.host)
	p.waits(p.guest)
	first := p.set(t, p.guest, true, 60_000)
	if first.Hold == nil || first.W.Playing || first.W.PositionMs != 60_000 {
		t.Fatalf("a seek while playing holds on the seek's position: %+v", first.W)
	}
	v = p.ready(t, p.host, first, service.Ready)
	if again := p.set(t, p.guest, true, 60_200); again.Hold == nil || again.Hold.ID != first.Hold.ID || again.W.Version != v.W.Version {
		t.Fatal("a play at the hold's position changes nothing")
	}
	second := p.set(t, p.guest, true, 90_000)
	if second.Hold == nil || second.Hold.ID == first.Hold.ID || second.W.PositionMs != 90_000 || !same(statuses(second), []string{service.Opening, service.Opening}) {
		t.Fatalf("a seek during a hold starts another: %+v %v", second.W, second.Hold)
	}
	if v := p.ready(t, p.host, first, service.Ready); !same(statuses(v), []string{service.Opening, service.Opening}) {
		t.Fatal("a report on an earlier hold is ignored")
	}
	cancelled := p.set(t, p.host, false, 90_000)
	if cancelled.Hold != nil || cancelled.W.Playing || cancelled.W.PausedBy == nil || *cancelled.W.PausedBy != p.host.AccountID {
		t.Fatalf("a play or pause during a hold cancels it, paused: %+v %+v", cancelled.W, cancelled.Hold)
	}

	if v := p.set(t, p.guest, false, 120_000); v.Hold != nil || v.W.PositionMs != 120_000 {
		t.Fatalf("a seek while paused does not hold: %+v", v.W)
	}
	if v := p.set(t, p.guest, true, 120_000); v.Hold == nil || v.W.Playing || v.W.PositionMs != 120_000 {
		t.Fatalf("resuming holds: %+v", v.W)
	}
}

// A waiting device that has not checked in for NotResponding shows so and
// is still waited for; past Present it is no longer listed or waited for.
func TestWatchTogetherHoldOutwaitsASilentDeviceOnlyUntilItIsGone(t *testing.T) {
	start := time.Date(2026, 12, 11, 20, 0, 0, 0, time.UTC)
	p := newJoinedPair(t, start)
	p.waits(p.host)
	p.waits(p.guest)
	p.ready(t, p.host, p.set(t, p.host, true, 0), service.Ready)

	*p.now = start.Add(service.Unresponsive + time.Second)
	v := p.waits(p.host)
	if !same(statuses(v), []string{service.Ready, service.NotResponding}) || v.W.Playing {
		t.Fatalf("silent: %v", statuses(v))
	}
	*p.now = start.Add(service.Present + time.Second)
	v = p.waits(p.host)
	if v.Hold != nil || !v.W.Playing {
		t.Fatalf("gone, it is not waited for: %+v %+v", v.W, v.Hold)
	}
}

// A device that waits and joins one that plays, or rejoins it, catches up:
// the others play on with no hold, and the newcomer is waited for only by
// the next hold.
func TestWatchTogetherANewcomerCatchesUp(t *testing.T) {
	start := time.Date(2026, 12, 11, 20, 0, 0, 0, time.UTC)
	p := newJoinedPair(t, start)
	p.waits(p.host)
	v := p.ready(t, p.host, p.set(t, p.host, true, 0), service.Ready)
	if !v.W.Playing {
		t.Fatal("started")
	}
	for i, at := range []time.Duration{10 * time.Second, 20 * time.Second} {
		*p.now = start.Add(at)
		before := v.W
		joined, err := p.s.Join(p.household, p.id, p.third, item.Audience{}, true)
		if err != nil {
			t.Fatal(err)
		}
		if joined.Hold != nil || !joined.W.Playing || !joined.W.PositionAt.Equal(before.PositionAt) || joined.W.PositionMs != before.PositionMs {
			t.Fatalf("join %d: the others play on, unheld: %+v %+v", i, joined.W, joined.Hold)
		}
		v = joined
		if i == 0 {
			if err := p.s.Leave(p.household, p.third.AccountID, p.third.DeviceID, p.id, false, item.Audience{}); err != nil {
				t.Fatal(err)
			}
			v = p.waits(p.host)
		}
	}
	p.waits(p.host)
	p.waits(p.third)
	seek := p.set(t, p.host, true, 90_000)
	if seek.Hold == nil || !same(statuses(seek), []string{service.Opening, service.Ready, service.Opening}) {
		t.Fatalf("the next hold waits for the newcomer: %v", seek.Hold)
	}
}

// During a hold, a held poll answers within CheckIn even unchanged, so a
// device polling on checks in often enough to be seen responding.
func TestWatchTogetherHeldPollChecksInDuringAHold(t *testing.T) {
	p := newJoinedPair(t, time.Date(2026, 12, 11, 20, 0, 0, 0, time.UTC))
	p.s.CheckIn = 50 * time.Millisecond
	p.waits(p.host)
	v := p.set(t, p.host, true, 0)
	began := time.Now()
	got, err := p.s.Wait(context.Background(), p.household, p.guest.AccountID, p.id, v.W.Version, item.Audience{})
	if err != nil || got.W.Version != v.W.Version || time.Since(began) > time.Second {
		t.Fatalf("answered unchanged after %v: %v", time.Since(began), err)
	}
}

// The last unready device leaving starts the rest at once.
func TestWatchTogetherHoldEndsWhenTheUnreadyLeave(t *testing.T) {
	p := newJoinedPair(t, time.Date(2026, 12, 11, 20, 0, 0, 0, time.UTC))
	p.waits(p.host)
	p.waits(p.guest)
	v := p.ready(t, p.host, p.set(t, p.host, true, 0), service.Ready)
	if err := p.s.Leave(p.household, p.guest.AccountID, p.guest.DeviceID, p.id, false, item.Audience{}); err != nil {
		t.Fatal(err)
	}
	if after := p.waits(p.host); after.Hold != nil || !after.W.Playing || after.W.Version <= v.W.Version {
		t.Fatalf("%+v %+v", after.W, after.Hold)
	}
}
