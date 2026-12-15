package service_test

import (
	"database/sql"
	"slices"
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/account"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db/dbtest"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/item"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/library"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/live"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/watchstate"
)

type watching struct {
	t      *testing.T
	d      *sql.DB
	s      *service.Services
	who    uid.ID
	cursor string
}

// newWatching is an adult and movies a, b to watch.
func newWatching(t *testing.T) (*watching, uid.ID, uid.ID) {
	t.Helper()
	d := dbtest.Open(t)
	w := &watching{t: t, d: d, s: service.New(d)}
	a := &account.Account{Kind: account.Adult, Email: "a@example.test", Name: "A", PasswordHash: "x"}
	l := &library.Library{Name: "m", Kind: library.Movies}
	w.must(w.s.Accounts.Repo().Create(a, nil))
	w.must(w.s.Libraries.Repo().Create(l, nil))
	w.who = a.ID
	var ids []uid.ID
	for _, title := range []string{"a", "b"} {
		it := &item.Item{LibraryID: l.ID, Kind: item.Movie, ParsedTitle: title}
		w.must(w.s.Items.Repo().Create(it))
		ids = append(ids, it.ID)
	}
	w.cursor = w.s.Events.Cursor()
	return w, ids[0], ids[1]
}

func (w *watching) must(err error) {
	w.t.Helper()
	if err != nil {
		w.t.Fatal(err)
	}
}

// told is the items of the watch-state events since the last call, in order.
func (w *watching) told() []uid.ID {
	w.t.Helper()
	es, next, _, ok := w.s.Events.Since(w.cursor)
	if !ok {
		w.t.Fatal("cursor lost")
	}
	w.cursor = next
	var ids []uid.ID
	for _, e := range es {
		if e.Kind != live.WatchState || len(e.AccountIDs) != 1 || e.AccountIDs[0] != w.who {
			w.t.Fatalf("event %+v, want a watch state of %s", e, w.who)
		}
		ids = append(ids, *e.ItemID)
	}
	return ids
}

func (w *watching) plays(itemID uid.ID) int {
	w.t.Helper()
	var n int
	w.must(w.d.QueryRow(`SELECT count(*) FROM play WHERE account_id = ? AND item_id = ?`, w.who, itemID).Scan(&n))
	return n
}

func sameIDs(got []uid.ID, want ...uid.ID) bool { return slices.Equal(got, want) }

func TestSaveTellsANewStateAndLogsAPlayItCounts(t *testing.T) {
	w, a, _ := newWatching(t)
	st, err := w.s.WatchStates.Save(w.who, a, nil, watchstate.Play{Finished: true}, func(s *watchstate.State) { s.PlayCount++ })
	w.must(err)
	if st.PlayCount != 1 || st.LastPlayedAt == nil {
		t.Fatalf("state %+v, want one play stamped now", st)
	}
	if got := w.told(); !sameIDs(got, a) {
		t.Fatalf("told %v, want %s", got, a)
	}
	if n := w.plays(a); n != 1 {
		t.Fatalf("%d plays logged, want 1", n)
	}
}

func TestSaveTellsOnlyAPositionThatJumpsOrLeavesOrReachesTheStart(t *testing.T) {
	w, a, _ := newWatching(t)
	at := func(ms int64) func(*watchstate.State) { return func(s *watchstate.State) { s.PositionMs = ms } }
	for _, c := range []struct {
		ms   int64
		told bool
	}{
		{0, true},       // new
		{10_000, true},  // leaves the start
		{39_999, false}, // plays on
		{69_999, true},  // jumps 30 s
		{0, true},       // reaches the start
	} {
		_, err := w.s.WatchStates.Save(w.who, a, nil, watchstate.Play{}, at(c.ms))
		w.must(err)
		if got := w.told(); len(got) > 0 != c.told {
			t.Fatalf("position %d told %v, want told %v", c.ms, got, c.told)
		}
	}
	if n := w.plays(a); n != 0 {
		t.Fatalf("%d plays logged with no play counted, want 0", n)
	}
}

// A change as of an instant before the stored one's is dropped, untold,
// and the stored state answered.
func TestSaveDropsAChangeOlderThanTheStoredState(t *testing.T) {
	w, a, _ := newWatching(t)
	later := time.Now().UTC().Truncate(time.Millisecond)
	earlier := later.Add(-time.Minute)
	_, err := w.s.WatchStates.Save(w.who, a, &later, watchstate.Play{}, func(s *watchstate.State) { s.Mark(true, 0) })
	w.must(err)
	w.told()
	st, err := w.s.WatchStates.Save(w.who, a, &earlier, watchstate.Play{}, func(s *watchstate.State) { s.Mark(false, 0); s.PlayCount++ })
	w.must(err)
	if !st.Watched || !st.ChangedAt.Equal(later) || st.PlayCount != 1 {
		t.Fatalf("state %+v, want the stored one watched as of %s", st, later)
	}
	if got := w.told(); len(got) != 0 {
		t.Fatalf("told %v, want nothing", got)
	}
	if n := w.plays(a); n != 1 {
		t.Fatalf("%d plays logged, want only the stored change's 1", n)
	}
}

func TestSaveAsOfNowLeavesAnUnchangedStateAlone(t *testing.T) {
	w, a, _ := newWatching(t)
	progress := func(s *watchstate.State) { s.Progress(60_000, nil) }
	w.must(w.s.WatchStates.SaveUntold(w.who, a, watchstate.Play{}, progress))
	first, err := w.s.WatchStates.Repo().Get(w.who, a)
	w.must(err)
	time.Sleep(2 * time.Millisecond)
	w.must(w.s.WatchStates.SaveUntold(w.who, a, watchstate.Play{}, progress))
	st, err := w.s.WatchStates.Repo().Get(w.who, a)
	w.must(err)
	if !st.ChangedAt.Equal(first.ChangedAt) || !st.LastPlayedAt.Equal(*first.LastPlayedAt) {
		t.Fatalf("state %+v, want it as first saved %+v", st, first)
	}
	w.must(w.s.WatchStates.SaveUntold(w.who, a, watchstate.Play{}, func(s *watchstate.State) { s.Progress(70_000, nil) }))
	if st, err = w.s.WatchStates.Repo().Get(w.who, a); err != nil || st.PositionMs != 70_000 {
		t.Fatalf("state %+v, %v; want a moved position saved", st, err)
	}
}

func TestSaveAsOfAnInstantKeepsAnUnchangedStatesInstant(t *testing.T) {
	w, a, _ := newWatching(t)
	earlier := time.Now().UTC().Truncate(time.Millisecond).Add(-time.Minute)
	later := earlier.Add(30 * time.Second)
	mark := func(s *watchstate.State) { s.Mark(true, 0) }
	_, err := w.s.WatchStates.Save(w.who, a, &earlier, watchstate.Play{}, mark)
	w.must(err)
	st, err := w.s.WatchStates.Save(w.who, a, &later, watchstate.Play{}, mark)
	w.must(err)
	// A client's instant decides which change wins, so it is kept even when nothing else changed.
	if !st.ChangedAt.Equal(later) {
		t.Fatalf("changed at %s, want %s", st.ChangedAt, later)
	}
}

func TestSaveUntoldSavesAndTellsNoOne(t *testing.T) {
	w, a, _ := newWatching(t)
	w.must(w.s.WatchStates.SaveUntold(w.who, a, watchstate.Play{}, func(s *watchstate.State) { s.PlayCount++ }))
	st, err := w.s.WatchStates.Repo().Get(w.who, a)
	if err != nil || st.PlayCount != 1 {
		t.Fatalf("state %+v, %v; want one play saved", st, err)
	}
	if got := w.told(); len(got) != 0 {
		t.Fatalf("told %v, want nothing", got)
	}
	if n := w.plays(a); n != 1 {
		t.Fatalf("%d plays logged, want 1", n)
	}
}

func TestMarkTellsWhatChangedInOrder(t *testing.T) {
	w, a, b := newWatching(t)
	w.must(w.s.WatchStates.Mark(w.who, []uid.ID{a}, true, nil))
	w.told()
	w.must(w.s.WatchStates.Mark(w.who, []uid.ID{b, a}, true, nil))
	if got := w.told(); !sameIDs(got, b) {
		t.Fatalf("told %v, want only %s, which changed", got, b)
	}
	w.must(w.s.WatchStates.Mark(w.who, []uid.ID{b, a}, false, nil))
	if got := w.told(); !sameIDs(got, b, a) {
		t.Fatalf("told %v, want %s then %s", got, b, a)
	}
}

// One item failing to save leaves every item of the selection as it was,
// and tells nothing.
func TestMarkSavesAllOrNothing(t *testing.T) {
	w, a, _ := newWatching(t)
	if err := w.s.WatchStates.Mark(w.who, []uid.ID{a, uid.New()}, true, nil); err == nil {
		t.Fatal("marking a missing item saved")
	}
	if st, err := w.s.WatchStates.Repo().Get(w.who, a); err == nil {
		t.Fatalf("state %+v saved by a rolled-back mark", st)
	}
	if got := w.told(); len(got) != 0 {
		t.Fatalf("told %v, want nothing", got)
	}
}

// A change saved while another is between its read and its write applies
// to what that one saved, not to what both read.
func TestWatchStateChangesDoNotLoseEachOther(t *testing.T) {
	w, a, _ := newWatching(t)
	entered := make(chan struct{})
	first := make(chan error, 1)
	go func() {
		_, err := w.s.WatchStates.Save(w.who, a, nil, watchstate.Play{}, func(s *watchstate.State) {
			close(entered)
			time.Sleep(200 * time.Millisecond) // long enough for the second to save, were it let through
			s.PlayCount++
		})
		first <- err
	}()
	<-entered
	if _, err := w.s.WatchStates.Save(w.who, a, nil, watchstate.Play{}, func(s *watchstate.State) { s.PlayCount++ }); err != nil {
		t.Fatal(err)
	}
	if err := <-first; err != nil {
		t.Fatal(err)
	}
	st, err := w.s.WatchStates.Repo().Get(w.who, a)
	if err != nil || st.PlayCount != 2 {
		t.Fatalf("play count %d, want both changes: %v", st.PlayCount, err)
	}
}
