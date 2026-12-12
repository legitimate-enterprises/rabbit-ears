package service_test

import (
	"testing"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/station"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/watchstate"
)

// A state read in progress and deleted before the entry is built still
// resumes with the state read, not nil.
func TestResumingEntryKeepsAStateDeletedMeanwhile(t *testing.T) {
	a := newAiring(t)
	v := station.Viewer{ProfileID: a.owner.ID}
	at := a.now
	w := &watchstate.State{AccountID: a.owner.ID, ItemID: a.film("Kite", "G", 60), PositionMs: 5, LastPlayedAt: &at, ChangedAt: at}
	en, ok, err := a.s.Home.ResumingEntry(v, w)
	a.must(err)
	if !ok || en.State != w {
		t.Fatalf("entry state = %v ok %v, want the state read", en.State, ok)
	}
}

func TestResumingEntrySkipsAnItemDeleted(t *testing.T) {
	a := newAiring(t)
	w := &watchstate.State{AccountID: a.owner.ID, ItemID: uid.New(), PositionMs: 5, ChangedAt: time.Now()}
	_, ok, err := a.s.Home.ResumingEntry(station.Viewer{ProfileID: a.owner.ID}, w)
	a.must(err)
	if ok {
		t.Fatal("an item that is gone is skipped")
	}
}
